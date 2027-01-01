/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>, Marlamin <marlamin@marlamin.com>
	License: MIT

	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */
const core = require('../../core');
const recorder = require('../../export-recorder');
const log = require('../../log');
const path = require('path');
const generics = require('../../generics');
const staging = require('../../staging');
const listfile = require('../../casc/listfile');

const BLPFile = require('../../casc/blp');
const M2Loader= require('../loaders/M2Loader');
const SKELLoader = require('../loaders/SKELLoader');
const { NO_GLOBAL_SEQUENCE } = require('../loaders/M2Generics');
const OBJWriter = require('../writers/OBJWriter');
const MTLWriter = require('../writers/MTLWriter');
const STLWriter = require('../writers/STLWriter');
const JSONWriter = require('../writers/JSONWriter');
const GLTFWriter = require('../writers/GLTFWriter');
const SceneWriter = require('../writers/SceneWriter');
const AnimationSelection = require('../AnimationSelection');
const GeosetMapper = require('../GeosetMapper');
const SurfaceTracks = require('../SurfaceTracks');
const ShaderMapper = require('../ShaderMapper');
const { read_cameras, read_particle_emitters } = require('../loaders/M2Extras');
const { get_display_texture_index } = require('../ReplaceableTextures');
const ExportHelper = require('../../casc/export-helper');
const BufferWrapper = require('../../buffer');
const { get_slot_name } = require('../../wow/EquipmentSlots');
const { get_texture, prepare_texture, write_texture } = require('./write-texture');

/**
 * Get the name of an equipment model. NPC armor has a display, but no item. Parts of the
 * character itself, such as horns, have the ID of their model in place of a slot.
 * @param {{ slot_id: number, item_id?: number, display_id?: number, is_part?: boolean }} equip
 * @returns {string}
 */
const get_equipment_name = ({ slot_id, item_id, display_id, is_part }) => {
	if (is_part)
		return `Part_${slot_id}`;

	const slot_name = get_slot_name(slot_id) || `Slot${slot_id}`;
	return !item_id && display_id ? `${slot_name}_Display${display_id}` : `${slot_name}_Item${item_id}`;
};

/**
 * Get which texture an equipment model uses. Parts of the character itself have those of the
 * character, such as its skin, and items those of their display.
 * @param {M2Loader} m2
 * @param {number} texture_index
 * @param {{ textures?: number[], part_textures?: { skin: Map<number, number>, files: Map<number, number> } }} equip
 * @returns {string|number|undefined} Its key in the exported textures
 */
const get_equipment_texture = (m2, texture_index, { textures, part_textures }) => {
	const type = m2.textureTypes[texture_index];

	if (part_textures !== undefined && type > 0)
		return part_textures.skin.has(type) ? 'data-' + part_textures.skin.get(type) : part_textures.files.get(type);

	const display_index = get_display_texture_index(type);
	return display_index !== -1 ? textures?.[display_index] : m2.textures[texture_index]?.fileDataID;
};

/**
 * Get the files of all textures that an equipment model can use.
 * @param {M2Loader} m2
 * @param {{ textures?: number[], part_textures?: { files: Map<number, number> } }} equip
 * @returns {Set<number>}
 */
const get_equipment_texture_files = (m2, { textures, part_textures }) => {
	const part_files = [...part_textures?.files ?? []].filter(([type]) => m2.textureTypes.includes(type)).map(([, file_data_id]) => file_data_id);
	return new Set([...(textures ?? []), ...m2.textures.map(texture => texture.fileDataID), ...part_files].filter(file_data_id => file_data_id > 0));
};

// Same as in M2RendererGL.
const M2_ALPHA_CUTOFF = 128 / 255;

// opaque, alpha key and alpha, the modes after these are for effects
const LAST_SOLID_BLEND_MODE = 2;

// Events which are left at the start of animations that do not use them. This is the case if
// they are there in more animations than this, models which use them properly have far less.
const PLACEHOLDER_EVENTS = ['$HIT', '$CST'];
const PLACEHOLDER_RATIO = 0.25;

/**
 * Get the glTF material properties for a texture unit.
 * @param {M2Loader} m2
 * @param {object} texUnit
 * @returns {object|undefined}
 */
const get_gltf_surface = (m2, texUnit) => {
	const material = m2.materials[texUnit?.materialIndex];
	return material && GLTFWriter.get_surface(material.blendingMode, (material.flags & 0x4) !== 0, M2_ALPHA_CUTOFF);
};

/**
 * Get the texture units of a geoset which are drawn on top of the first.
 * @param {Skin} skin
 * @param {number} index - Index of the geoset.
 * @returns {object[]}
 */
const get_further_units = (skin, index) => skin.textureUnits.filter(unit => unit.skinSectionIndex === index).slice(1);

/**
 * Get the texture which a skin uses in place of a replaceable texture.
 * @param {number} textureType
 * @param {number[]} textures - Textures of the skin.
 * @returns {number|undefined}
 */
const get_variant_texture = (textureType, textures) => {
	const index = get_display_texture_index(textureType);
	return index !== -1 ? textures?.[index] : 0;
};

/**
 * Convert a position from the coordinates of the game.
 * @param {number[]} position
 * @returns {number[]}
 */
const convert_position = ([x, y, z]) => [x, z, -y];

/**
 * Get the attachment points of a model. Like in the preview, the ones in the model itself have
 * priority over those in its skeleton.
 * @param {M2Loader} m2
 * @param {SKELLoader} [skel]
 * @returns {Array<{ id: number, bone: number, position: number[] }>}
 */
const get_attachments = (m2, skel) => {
	const ids = new Set([...(m2.attachments ?? []), ...(skel?.attachments ?? [])].map(e => e.id));

	return [...ids].sort((a, b) => a - b)
		.map(id => m2.getAttachmentById(id) ?? skel?.getAttachmentById(id))
		.filter(e => e)
		.map(({ id, bone, position }) => ({ id, bone, position: convert_position(position) }));
};

/**
 * Replace animations of a parent skeleton with those of its child, for example those which
 * a race has instead of the ones from the race it is based on.
 * @param {SKELLoader} parent
 * @param {SKELLoader} child
 * @returns {Map<number, number>} Indices of the replaced animations, and of those of the child.
 */
function merge_child_animations(parent, child) {
	const replaced = new Map();
	const tracks = ['translation', 'rotation', 'scale'];
	const bone_count = Math.min(parent.bones.length, child.bones.length);
	const is_global = track => track.globalSeq !== NO_GLOBAL_SEQUENCE;

	// tracks which loop on their own are not part of an animation, so those of the child always apply
	const loop_count = parent.globalLoops.length;
	parent.globalLoops = [...parent.globalLoops, ...child.globalLoops];

	for (let bi = 0; bi < bone_count; bi++) {
		for (const track of tracks) {
			const target = parent.bones[bi][track];
			const source = child.bones[bi][track];
			if (is_global(source) && source.timestamps[0]?.length > 0 && (is_global(target) || target.timestamps.length === 0))
				parent.bones[bi][track] = { ...source, globalSeq: source.globalSeq + loop_count };
		}
	}

	for (let i = 0; i < parent.animations.length; i++) {
		const { id, variationIndex } = parent.animations[i];
		const child_idx = child.animations.findIndex(e => e.id === id && e.variationIndex === variationIndex);

		// keep the animation of the parent if that of the child could not be loaded
		if (child_idx < 0 || !child.bones.some(bone => tracks.some(track => !is_global(bone[track]) && bone[track].timestamps[child_idx]?.length > 0)))
			continue;

		// the duration can be different
		parent.animations[i] = child.animations[child_idx];
		replaced.set(i, child_idx);

		for (let bi = 0; bi < bone_count; bi++) {
			for (const track of tracks) {
				const { timestamps, values } = parent.bones[bi][track];
				const source = child.bones[bi][track];

				if (is_global(parent.bones[bi][track]) || is_global(source))
					continue;

				let source_timestamps = source.timestamps[child_idx] ?? [];
				let source_values = source.values[child_idx] ?? [];

				// bones which are not scaled have the scale of the first animation in the same
				// skeleton, without this GLTFWriter would use that of the parent
				if (track === 'scale' && source_timestamps.length === 0 && (source.values[0]?.length > 0 || values[0]?.length > 0)) {
					source_timestamps = [0];
					source_values = [source.values[0]?.[0] ?? [1, 1, 1]];
				}

				if (source_timestamps.length > 0) {
					// tracks can have less entries than there are animations
					while (timestamps.length < parent.animations.length) {
						timestamps.push([]);
						values.push([]);
					}

					timestamps[i] = source_timestamps;
					values[i] = source_values;
				} else if (i < timestamps.length) {
					timestamps[i] = [];
					values[i] = [];
				}
			}
		}
	}

	return replaced;
}

/**
 * Remove events which are not actually part of the animations. Many creatures have some at the
 * start of most animations, including those without an attack.
 * @param {Array<Array<{ id: string, time: number }>>} animations - Events of each animation.
 * @param {function(number): boolean} [is_loaded] - Whether the events of an animation are known, those of the others are empty.
 * @returns {Array<Array<{ id: string, time: number }>>}
 */
const remove_placeholder_events = (animations, is_loaded = () => true) => {
	const count = animations.filter((_, i) => is_loaded(i)).length;

	const is_placeholder = (events, id) => {
		const times = events.filter(e => e.id === id).map(e => e.time);
		return times.length > 0 && times.every(time => time === 0);
	};

	const unused = PLACEHOLDER_EVENTS.filter(id =>
		animations.filter(events => is_placeholder(events, id)).length > count * PLACEHOLDER_RATIO);

	return animations.map(events => {
		const removed = unused.filter(id => is_placeholder(events, id));
		return events.filter(e => !removed.includes(e.id));
	});
};

/**
 * Get a model for SurfaceTracks of which all animations are in the same place.
 * @param {M2Loader} m2
 * @param {Array} animations
 * @param {Map<number, BufferWrapper>} anim_files
 * @returns {{ animations: Array, get_source: function }}
 */
const get_surface_model = (m2, animations, anim_files) => {
	const tracks = m2.getSurfaceTracks(animations, anim_files);
	return { animations, get_source: index => ({ ...tracks, index }) };
};

class M2Exporter {
	/**
	 * Construct a new M2Exporter instance.
	 * @param {BufferWrapper}
	 * @param {Array} variantTextures
	 * @param {number} fileDataID
	 */
	constructor(data, variantTextures, fileDataID) {
		this.m2 = new M2Loader(data);
		this.fileDataID = fileDataID;
		this.variantTextures = variantTextures;
		this.dataTextures = new Map();
		this.scale = 1;
	}

	/**
	 * Set the size of the model in glTF exports.
	 * @param {number} scale
	 */
	setScale(scale) {
		this.scale = scale;
	}

	/**
	 * Set the mask array used for geoset control.
	 * @param {Array} mask
	 */
	setGeosetMask(mask) {
		this.geosetMask = mask;
	}

	/**
	 * Get the geosets of this model as they are before choosing a skin.
	 * @returns {Promise<Array<{ id: number, checked: boolean }>>}
	 */
	async getDefaultGeosets() {
		await this.m2.load();
		const skin = await this.m2.getSkin(0);
		return skin.subMeshes.map(({ submeshID }) => ({ id: submeshID, checked: GeosetMapper.isDefaultGeoset(submeshID) }));
	}

	/**
	 * Load the bones of this model and the list of its animations, which can be in files of their own.
	 * @returns {Promise<M2Loader|SKELLoader>} What has the bones and animations.
	 */
	async loadRig() {
		const load_skeleton = async (file_data_id) => {
			const skeleton = new SKELLoader(await core.view.casc.getFile(file_data_id));
			await skeleton.load();
			return skeleton;
		};

		await this.m2.load();
		this.rig = this.child_rig = this.m2;

		if (this.m2.skeletonFileID)
			this.rig = this.child_rig = await load_skeleton(this.m2.skeletonFileID);

		if (this.child_rig.parent_skel_file_id > 0) {
			this.rig = await load_skeleton(this.child_rig.parent_skel_file_id);
			this.rig.addAnimationsOf(this.child_rig);
		}

		return this.rig;
	}

	/**
	 * Load the keyframes and events of animations. Call loadRig() first.
	 * @param {AnimationSelection|null} selection - The only animations to load, null for all.
	 */
	async loadAnimations(selection) {
		// each skeleton has .anim files of its own, which only match its own bones
		await this.rig.loadAnims(selection?.required);
		if (this.child_rig !== this.rig)
			await this.child_rig.loadAnims(selection?.get_required_of(this.rig.animations, this.child_rig.animations));
	}

	/**
	 * Get the animations of this model, along with everything that changes in them. This can only
	 * be called once, after loadRig() and loadAnimations().
	 * @param {AnimationSelection|null} selection - The only animations to include, null for all.
	 * @returns {{ animations: Array, bones: Array, events: Array<object[]>, surface_model: object }}
	 */
	getAnimations(selection) {
		const { m2, rig, child_rig } = this;
		const { animations, bones } = rig;
		let events, surface_model;

		if (rig === child_rig) {
			// the events and surfaces of a model with a skeleton are in different parts of .anim files than its bones
			const anim_files = rig === m2 ? m2.animFiles : rig.animEventFiles;
			events = m2.getAnimationEvents(animations, anim_files);
			surface_model = get_surface_model(m2, animations, anim_files);
		} else {
			// durations are needed as they were before the animations are replaced
			const parent_events = m2.getAnimationEvents(animations, null, m2.parentEventTracks ?? []);
			const child_events = m2.getAnimationEvents(child_rig.animations, child_rig.animEventFiles);
			const child_tracks = m2.getSurfaceTracks(child_rig.animations, child_rig.animEventFiles);

			// the child skeleton is authoritative for the animations it contains
			const replaced = merge_child_animations(rig, child_rig);
			events = parent_events.map((parent, i) => replaced.has(i) ? child_events[replaced.get(i)] : parent);
			surface_model = {
				animations,
				get_source: i => replaced.has(i) ? { ...child_tracks, index: replaced.get(i) } : { weights: m2.parentTextureWeights, index: i }
			};
		}

		if (selection === null)
			return { animations, bones, events: remove_placeholder_events(events), surface_model };

		events = remove_placeholder_events(events, i => (animations[i].flags & 0x20) !== 0 || selection.required.has(i));
		return selection.apply({ animations, bones, events, surface_model });
	}

	/**
	 * Get the attachment points of this model, in the order of their IDs. Call loadRig() first.
	 * @returns {Array<{ id: number, bone: number, position: number[] }>}
	 */
	getAttachments() {
		return get_attachments(this.m2, this.rig === this.m2 ? undefined : this.rig);
	}

	/**
	 * Set the skins to include in a glTF export, which the Blender extension can switch between.
	 * This is used in place of the geoset mask and variant textures.
	 * @param {Array<{ name: string, textures: number[], geosets: Array<{ checked: boolean }> }>} skins
	 * @param {number} selected - Index of the skin to show at first.
	 */
	setSkins(skins, selected) {
		this.skins = skins;
		this.selectedSkin = selected;
		this.variantTextures = skins[selected].textures;
	}

	/**
	 * Check if a mesh is an effect which a skin has no texture for. These are not
	 * meant to be visible, see isUnusedEffect() of M2RendererGL.
	 * @private
	 * @param {Skin} skin
	 * @param {number} index - Index of the mesh.
	 * @param {number[]} textures - Textures of the skin.
	 * @returns {boolean}
	 */
	_isUnusedEffect(skin, index, textures) {
		// without any textures, it is not known which skin the model has.
		if (!textures?.some(id => id > 0))
			return false;

		const texUnit = skin.textureUnits.find(tex => tex.skinSectionIndex === index);
		if (!(this.m2.materials[texUnit?.materialIndex]?.blendingMode > LAST_SOLID_BLEND_MODE))
			return false;

		return this.m2.textureCombos.slice(texUnit.textureComboIndex, texUnit.textureComboIndex + texUnit.textureCount).some(textureIndex => {
			const type = this.m2.textureTypes[textureIndex];
			return get_display_texture_index(type) !== -1 && !this.dataTextures.has(type) && !(get_variant_texture(type, textures) > 0);
		});
	}

	/**
	 * Check if a mesh is part of the export, which depends on its geoset and textures.
	 * @private
	 * @param {Skin} skin
	 * @param {number} index - Index of the mesh.
	 * @returns {boolean}
	 */
	_isMeshEnabled(skin, index) {
		if (this.skins)
			return this.skins.some(({ textures, geosets }) => geosets[index].checked && !this._isUnusedEffect(skin, index, textures));

		if (this.geosetMask && !this.geosetMask[index]?.checked)
			return false;

		return !this._isUnusedEffect(skin, index, this.variantTextures);
	}

	/**
	 * Get the textures which are only used by skins other than the selected one.
	 * @private
	 * @returns {Array<{ fileDataID: number }>}
	 */
	_getSkinTextures() {
		const get_textures = skin => this.m2.textureTypes.map(type => get_variant_texture(type, skin.textures)).filter(id => id > 0);
		const known = new Set(this.skins ? get_textures(this.skins[this.selectedSkin]) : []);
		const textures = [];

		for (const id of this.skins?.flatMap(get_textures) ?? []) {
			if (!known.has(id)) {
				known.add(id);
				textures.push({ fileDataID: id });
			}
		}

		return textures;
	}

	/**
	 * Set posed geometry to use instead of bind pose
	 * @param {Float32Array} vertices
	 * @param {Float32Array} normals
	 */
	setPosedGeometry(vertices, normals) {
		this.posedVertices = vertices;
		this.posedNormals = normals;
	}

	/**
	 * Set geometry to use instead of what is in the file of the model, such as with the shape of
	 * a face. Posed geometry already has it.
	 * @param {ArrayLike<number>} vertices
	 * @param {ArrayLike<number>} normals
	 */
	setShapedGeometry(vertices, normals) {
		this.shapedVertices = vertices;
		this.shapedNormals = normals;
	}

	/**
	 * Export additional texture from canvas
	 */
	async addURITexture(out, dataURI) {
		this.dataTextures.set(out, dataURI);
	}

	/**
	 * Set equipment models to export alongside the main model (for OBJ/STL).
	 * @param {Array<{slot_id, item_id, renderer, vertices, normals, uv, uv2, textures}>} equipment
	 */
	setEquipmentModels(equipment) {
		this.equipmentModels = equipment;
	}

	/**
	 * Set equipment models for GLTF export (with bone data for rigging).
	 * @param {Array<{slot_id, item_id, renderer, vertices, normals, uv, uv2, boneIndices, boneWeights, textures, is_collection_style}>} equipment
	 */
	setEquipmentModelsGLTF(equipment) {
		this.equipmentModelsGLTF = equipment;
	}

	/**
	 * Export the textures for this M2 model (for GLB mode, returns buffers instead of writing).
	 * @param {string} out
	 * @param {boolean} raw
	 * @param {MTLWriter} mtl
	 * @param {ExportHelper} helper
	 * @param {boolean} [fullTexPaths=false]
	 * @param {boolean} [glbMode=false]
	 * @param {string} [modelName] - keeps data textures of models in the same directory apart
	 * @param {boolean} [deferred=false] - only prepare to write textures, see write() of the results
	 * @returns {Map<number, string>}
	 */
	async exportTextures(out, raw = false, mtl = null, helper, fullTexPaths = false, glbMode = false, modelName = '', deferred = false) {
		const config = core.config;
		const validTextures = new Map();
		const texture_buffers = new Map();
		const files_to_cleanup = [];

		if (!config.modelsExportTextures)
			return glbMode ? { validTextures, texture_buffers, files_to_cleanup } : validTextures;

		await this.m2.load();

		const useAlpha = config.modelsExportAlpha;
		const usePosix = config.pathFormat === 'posix';

		let textureIndex = 0;

		// Export data textures first.
		for (const [textureName, dataTexture] of this.dataTextures) {
			try {
				let texFile = (modelName ? modelName + '_' : '') + 'data-' + textureName + '.png';
				let texPath = path.join(out, texFile);
				const matName = 'mat_' + textureName;
				const data = BufferWrapper.fromBase64(dataTexture.replace(/^data[^,]+,/,''));
				let write;

				if (glbMode) {
					texture_buffers.set('data-' + textureName, data);
					log.write('Buffering data texture %d for GLB embedding', textureName);
				} else if (config.overwriteFiles || !await generics.fileExists(texPath)) {
					log.write('Exporting data texture %d -> %s', textureName, texPath);
					write = () => data.writeToFile(texPath);
					if (!deferred)
						await write();
				} else {
					log.write('Skipping data texture export %s (file exists, overwrite disabled)', texPath);
				}

				if (usePosix)
					texFile = ExportHelper.win32ToPosix(texFile);

				mtl?.addMaterial(matName, texFile);
				validTextures.set('data-' + textureName, {
					matName: fullTexPaths ? texFile : matName,
					matPathRelative: texFile,
					matPath: texPath,
					write: deferred ? write : undefined
				});
			} catch (e) {
				recorder.warn('Failed to export data texture %d for M2: %s', textureName, e.message);
			}

			textureIndex++;
		}

		textureIndex = 0;
		for (const texture of [...this.m2.textures, ...this._getSkinTextures()]) {
			// Abort if the export has been cancelled.
			if (helper.isCancelled())
				return;

			// Textures of other skins are not part of the model, so these do not have a type.
			const textureType = this.m2.textureTypes[textureIndex];
			let texFileDataID = texture.fileDataID;

			//TODO: Use m2.materials[texUnit.materialIndex].flags & 0x4 to determine if it's double sided
			
			if (textureType > 0) {
				// Data textures do not have a fileDataID.
				const targetFileDataID = this.dataTextures.has(textureType)
					? 'data-' + textureType
					: get_variant_texture(textureType, this.variantTextures);

				texFileDataID = targetFileDataID;

				// Backward patch the variant texture into the M2 instance so that
				// the MTL exports with the correct texture once we swap it here.
				texture.fileDataID = targetFileDataID;
			}

			if (!Number.isNaN(texFileDataID) && texFileDataID > 0) {
				try {
					let texFile = texFileDataID + (raw ? '.blp' : '.png');
					let texPath = path.join(out, texFile);

					// Default MTL name to the file ID (prefixed for Maya).
					let matName = 'mat_' + texFileDataID;
					let fileName = listfile.getByID(texFileDataID);

					if (fileName !== undefined) {
						matName = 'mat_' + path.basename(fileName.toLowerCase(), '.blp');

						// Remove spaces from material name for MTL compatibility.
						if (core.config.removePathSpaces)
							matName = matName.replace(/\s/g, '');
					}

					// Map texture files relative to its own path.
					if (config.enableSharedTextures) {
						if (fileName !== undefined) {
							// Replace BLP extension with PNG.
							if (raw === false)
								fileName = ExportHelper.replaceExtension(fileName, '.png');
						} else {
							// Handle unknown files.
							fileName = listfile.formatUnknownFile(texFile);
						}

						texPath = ExportHelper.getExportPath(fileName);
						texFile = path.relative(out, texPath);
					}

					const file_existed = await generics.fileExists(texPath);
					const options = { raw, mask: useAlpha ? 0b1111 : 0b0111 };
					let write;

					if (glbMode && !raw) {
						// glb mode: convert to PNG buffer without writing
						texture_buffers.set(texFileDataID, await get_texture(texFileDataID, options.mask));
						log.write('Buffering M2 texture %d for GLB embedding', texFileDataID);

						if (!file_existed)
							files_to_cleanup.push(texPath);
					} else if (deferred) {
						if (config.overwriteFiles || !file_existed)
							write = await prepare_texture(helper, texFileDataID, texPath, options);
					} else if (!staging.has(texPath) && (config.overwriteFiles || !file_existed)
						&& await write_texture(helper, texFileDataID, texPath, options)) {
						log.write('Exported M2 texture %d -> %s', texFileDataID, texPath);
					} else {
						log.write('Skipping M2 texture export %s (already exported)', texPath);
					}

					if (usePosix)
						texFile = ExportHelper.win32ToPosix(texFile);

					mtl?.addMaterial(matName, texFile);
					validTextures.set(texFileDataID, {
						matName: fullTexPaths ? texFile : matName,
						matPathRelative: texFile,
						matPath: texPath,
						write
					});
				} catch (e) {
					recorder.warn('Failed to export texture %d for M2: %s', texFileDataID, e.message);
				}
			}

			textureIndex++;
		}

		if (glbMode)
			return { validTextures, texture_buffers, files_to_cleanup };

		return validTextures;
	}

	/**
	 * Export the M2 model with its skeleton and animations.
	 * @param {string} out
	 * @param {ExportHelper} helper
	 * @param {string} [format] - "gltf", "glb", or "scene" for .blend exports, see SceneWriter.
	 */
	async exportAsGLTF(out, helper, format = 'gltf') {
		const ext = '.' + format;
		const outGLTF = ExportHelper.replaceExtension(out, ext);
		const outDir = path.dirname(out);

		// Skip export if file exists and overwriting is disabled.
		if (!core.config.overwriteFiles && await generics.fileExists(outGLTF))
			return log.write('Skipping %s export of %s (already exists, overwrite disabled)', format.toUpperCase(), outGLTF);

		await this.m2.load();
		const skin = await this.m2.getSkin(0);

		const model_name = path.basename(outGLTF, ext);
		const gltf = format === 'scene' ? new SceneWriter(out, model_name) : new GLTFWriter(out, model_name);
		log.write('Exporting M2 model %s as %s: %s', model_name, format.toUpperCase(), outGLTF);

		// skeletons and animations can be in files of their own.
		const rig = await this.loadRig();
		const selection = AnimationSelection.from_settings(rig.animations);
		if (core.config.modelsExportAnimations)
			await this.loadAnimations(selection);

		const { animations, bones, events, surface_model } = this.getAnimations(selection);

		gltf.setAnimations(animations);
		gltf.setGlobalLoops(rig.globalLoops);
		gltf.setBonesArray(bones);
		gltf.setAnimationEvents(events);
		gltf.setScale(this.scale);

		const surface_tracks = new SurfaceTracks();
		const get_surface_tracks = surface_tracks.addModel({ m2: this.m2, ...surface_model }, core.config.modelsExportAnimations);
		gltf.setSurfaceTracks(surface_tracks.tracks);

		if (core.config.modelsExportAttachments)
			gltf.setAttachments(this.getAttachments());

		if (core.config.modelsExportCameras) {
			gltf.setCameras(read_cameras(this.m2, this.child_rig.animations).map(camera => ({
				...camera,
				position: convert_position(camera.position),
				target: convert_position(camera.target)
			})));
		}

		gltf.setVerticesArray(this.shapedVertices ?? this.m2.vertices);
		gltf.setNormalArray(this.shapedNormals ?? this.m2.normals);
		gltf.setBoneWeightArray(this.m2.boneWeights);
		gltf.setBoneIndexArray(this.m2.boneIndices)

		gltf.addUVArray(this.m2.uv);
		gltf.addUVArray(this.m2.uv2);

		// textures are files of their own only next to .gltf files.
		let textureMap;
		if (format !== 'gltf') {
			const result = await this.exportTextures(outDir, false, null, helper, true, true, model_name);
			textureMap = result.validTextures;
			gltf.setTextureBuffers(result.texture_buffers);
		} else {
			textureMap = await this.exportTextures(outDir, false, null, helper, true, false, model_name, core.config.exportSimpleMaterials);
		}

		gltf.setTextureMap(textureMap);

		if (core.config.modelsExportParticles) {
			// textures of the selected skin have already been assigned by exportTextures()
			const texture_keys = [...textureMap.keys()];
			gltf.setParticleEmitters(read_particle_emitters(this.m2, this.child_rig.animations).map(({ bone, position, textures, info }) => ({
				bone,
				position: convert_position(position),
				info: { ...info, images: textures.map(index => texture_keys.indexOf(this.m2.textures[index]?.fileDataID)) }
			})));
		}

		if (this.skins)
			gltf.setSkins(this.skins.map(skin => skin.name), this.selectedSkin);

		for (let mI = 0, mC = skin.subMeshes.length; mI < mC; mI++) {
			// Skip geosets that are not enabled.
			if (!this._isMeshEnabled(skin, mI))
				continue;

			const mesh = skin.subMeshes[mI];
			const indices = new Array(mesh.triangleCount);
			for (let vI = 0; vI < mesh.triangleCount; vI++)
				indices[vI] = skin.indices[skin.triangles[mesh.triangleStart + vI]];

			let texture = null;
			const texUnit = skin.textureUnits.find(tex => tex.skinSectionIndex === mI);
			if (texUnit)
				texture = this.m2.textures[this.m2.textureCombos[texUnit.textureComboIndex]];

			let matName;
			if (texture?.fileDataID && textureMap.has(texture.fileDataID))
				matName = textureMap.get(texture.fileDataID).matName;

			if (texUnit && this.dataTextures.has(this.m2.textureTypes[this.m2.textureCombos[texUnit.textureComboIndex]])) {
				const dataTextureKey = 'data-' + this.m2.textureTypes[this.m2.textureCombos[texUnit.textureComboIndex]];
				if (textureMap.has(dataTextureKey))
					matName = textureMap.get(dataTextureKey).matName;
			}

			const get_texture_key = textureIndex => {
				const dataTextureKey = 'data-' + this.m2.textureTypes[textureIndex];
				return textureMap.has(dataTextureKey) ? dataTextureKey : this.m2.textures[textureIndex]?.fileDataID;
			};

			// The images each skin uses for this geoset, or null if it does not have it.
			const get_skin_images = unit => this.skins?.map(({ textures, geosets }) => {
				if (!geosets[mI].checked || this._isUnusedEffect(skin, mI, textures))
					return null;

				return unit ? this._getImages(this.m2, unit, textureMap, textureIndex => {
					const textureType = this.m2.textureTypes[textureIndex];
					return textureType > 0 ? get_variant_texture(textureType, textures) : this.m2.textures[textureIndex]?.fileDataID;
				}) : [];
			});

			const renderState = this._getRenderState(this.m2, texUnit, textureMap, get_texture_key, get_surface_tracks);
			const skinImages = get_skin_images(texUnit);

			// Some geosets are drawn again with other textures, such as a glow on top.
			const layers = get_further_units(skin, mI).map(unit => ({
				...this._getRenderState(this.m2, unit, textureMap, get_texture_key, get_surface_tracks),
				skinImages: get_skin_images(unit)
			}));

			if (renderState && layers.length > 0)
				renderState.layers = layers;

			gltf.addMesh(GeosetMapper.getGeosetName(mI, mesh.submeshID), indices, matName, renderState, get_gltf_surface(this.m2, texUnit), skinImages);
		}

		// add equipment models for GLTF export
		if (this.equipmentModelsGLTF && this.equipmentModelsGLTF.length > 0) {
			for (const equip of this.equipmentModelsGLTF) {
				await this._addEquipmentToGLTF(gltf, equip, textureMap, outDir, format, helper, surface_tracks);
			}
		}

		selection?.warn_about_empty(gltf.get_empty_animations());
		await gltf.write(core.config.overwriteFiles, format);
	}

	/**
	 * Get the glTF images used by a texture unit, -1 for those which are not exported.
	 * @private
	 * @param {M2Loader} m2
	 * @param {object} texUnit
	 * @param {Map} textureMap
	 * @param {function} getTextureKey Maps an M2 texture index to a key of textureMap.
	 * @returns {number[]}
	 */
	_getImages(m2, texUnit, textureMap, getTextureKey) {
		// glTF images are written in the order of the texture map.
		const textureKeys = [...textureMap.keys()];
		const images = [];
		for (let i = 0; i < texUnit.textureCount; i++)
			images.push(textureKeys.indexOf(getTextureKey(m2.textureCombos[texUnit.textureComboIndex + i])));

		return images;
	}

	/**
	 * Describe how the game renders a texture unit, for inclusion in glTF exports.
	 * @private
	 * @param {M2Loader} m2
	 * @param {object} texUnit
	 * @param {Map} textureMap
	 * @param {function} getTextureKey Maps an M2 texture index to a key of textureMap.
	 * @param {function} getSurfaceTracks See SurfaceTracks.addModel().
	 * @returns {object|undefined}
	 */
	_getRenderState(m2, texUnit, textureMap, getTextureKey, getSurfaceTracks) {
		const material = m2.materials[texUnit?.materialIndex];
		if (!material)
			return undefined;

		const state = {
			blend: material.blendingMode,
			flags: material.flags,
			shader: texUnit.shaderID,
			textureCount: texUnit.textureCount,
			images: this._getImages(m2, texUnit, textureMap, getTextureKey),
			...getSurfaceTracks(texUnit)
		};

		const getTrack = track => track?.values.length > 0 ? { timestamps: track.timestamps, values: track.values } : undefined;
		const transforms = [0, 1].map(i => {
			const transform = m2.textureTransforms[m2.textureTransformsLookup[texUnit.textureTransformComboIndex + i]];
			return transform ? {
				translation: getTrack(transform.translation),
				rotation: getTrack(transform.rotation),
				scaling: getTrack(transform.scaling)
			} : null;
		});

		if (transforms.some(e => e !== null))
			state.transforms = transforms;

		return state;
	}

	/**
	 * Add equipment model to GLTF writer.
	 * @private
	 */
	async _addEquipmentToGLTF(gltf, equip, textureMap, outDir, format, helper, surface_tracks) {
		const { slot_id, item_id, renderer, vertices, normals, uv, uv2, boneIndices, boneWeights, attachment, is_collection_style } = equip;

		if (!renderer?.m2)
			return;

		const m2 = renderer.m2;
		await m2.load();

		const skin = await m2.getSkin(0);
		if (!skin)
			return;

		const equip_name = get_equipment_name(equip);

		// the animations of the character are not those of its equipment
		const surface_model = get_surface_model(m2, renderer.skelLoader?.animations ?? m2.animations, new Map());
		const get_surface_tracks = surface_tracks.addModel({ m2, ...surface_model }, false);

		// export equipment textures and build material map
		const config = core.config;

		if (config.modelsExportTextures) {
			for (const texFileDataID of get_equipment_texture_files(m2, equip)) {
				if (textureMap.has(texFileDataID))
					continue;

				try {
					const fileName = listfile.getByID(texFileDataID);
					let matName = 'mat_equip_' + texFileDataID;
					let texFile = texFileDataID + '.png';
					let texPath = path.join(outDir, texFile);

					if (fileName !== undefined) {
						matName = 'mat_' + path.basename(fileName.toLowerCase(), '.blp');
						if (config.removePathSpaces)
							matName = matName.replace(/\s/g, '');
					}

					if (config.enableSharedTextures && fileName !== undefined) {
						const sharedFileName = ExportHelper.replaceExtension(fileName, '.png');
						texPath = ExportHelper.getExportPath(sharedFileName);
						texFile = path.relative(outDir, texPath);
					}

					const options = { mask: config.modelsExportAlpha ? 0b1111 : 0b0111 };
					let write;

					if (format !== 'gltf') {
						const data = await core.view.casc.getFile(texFileDataID);
						const blp = new BLPFile(data);
						const png_buffer = blp.toModelTexture(options.mask);

						gltf.texture_buffers.set(texFileDataID, png_buffer);
					} else if (config.overwriteFiles || !await generics.fileExists(texPath)) {
						if (config.exportSimpleMaterials)
							write = await prepare_texture(helper, texFileDataID, texPath, options);
						else
							await write_texture(helper, texFileDataID, texPath, options);
					}

					const usePosix = config.pathFormat === 'posix';
					if (usePosix)
						texFile = ExportHelper.win32ToPosix(texFile);

					textureMap.set(texFileDataID, { matName, matPathRelative: texFile, matPath: texPath, write });
				} catch (e) {
					recorder.warn('Failed to export equipment GLTF texture %d: %s', texFileDataID, e.message);
				}
			}
		}

		const get_texture_key = textureIndex => get_equipment_texture(m2, textureIndex, equip);

		// build meshes for this equipment
		const meshes = [];
		let mesh_idx = 0;

		for (let mI = 0; mI < skin.subMeshes.length; mI++) {
			// check visibility via draw_calls if available
			const drawCall = renderer.draw_calls?.[mI];
			if (drawCall && (!drawCall.visible || renderer.isUnusedEffect?.(drawCall)))
				continue;

			const mesh = skin.subMeshes[mI];
			const triangles = new Array(mesh.triangleCount);
			for (let vI = 0; vI < mesh.triangleCount; vI++)
				triangles[vI] = skin.indices[skin.triangles[mesh.triangleStart + vI]];

			// find texture for this submesh
			const texUnit = skin.textureUnits.find(tex => tex.skinSectionIndex === mI);
			const texInfo = texUnit && textureMap.get(get_texture_key(m2.textureCombos[texUnit.textureComboIndex]));

			const renderState = this._getRenderState(m2, texUnit, textureMap, get_texture_key, get_surface_tracks);
			const layers = get_further_units(skin, mI).map(unit => this._getRenderState(m2, unit, textureMap, get_texture_key, get_surface_tracks));
			if (renderState && layers.length > 0)
				renderState.layers = layers;

			meshes.push({
				name: `${mesh_idx++}`,
				triangles,
				matName: texInfo?.matName ?? null,
				renderState,
				surface: get_gltf_surface(m2, texUnit)
			});
		}

		// add equipment to GLTF
		gltf.addEquipmentModel({
			name: equip_name,
			vertices: vertices,
			normals: normals,
			uv: uv,
			uv2: uv2,
			boneIndices: is_collection_style ? boneIndices : null,
			boneWeights: is_collection_style ? boneWeights : null,
			attachment: attachment ? {
				bone: attachment.bone,
				position: convert_position(attachment.position)
			} : null,
			meshes
		});

		log.write('Added equipment GLTF meshes for slot %d (item %d)', slot_id, item_id);
	}

	/**
	 * Export equipment model geometry and textures to OBJ/MTL.
	 * @private
	 */
	async _exportEquipmentToOBJ(obj, mtl, outDir, equip, validTextures, helper, fileManifest) {
		const config = core.config;
		const useAlpha = config.modelsExportAlpha;
		const usePosix = config.pathFormat === 'posix';
		const { slot_id, item_id, renderer, vertices, normals, uv, uv2 } = equip;

		if (!renderer?.m2)
			return;

		const m2 = renderer.m2;
		await m2.load();

		const skin = await m2.getSkin(0);
		if (!skin)
			return;

		// build UV arrays
		const uvArrays = [];
		if (uv)
			uvArrays.push(uv);

		if (config.modelsExportUV2 && uv2)
			uvArrays.push(uv2);

		// append geometry to OBJ
		obj.appendGeometry(vertices, normals, uvArrays);

		// export equipment textures and build material map
		if (config.modelsExportTextures) {
			for (const texFileDataID of get_equipment_texture_files(m2, equip)) {
				if (validTextures.has(texFileDataID))
					continue;

				try {
					let texFile = texFileDataID + '.png';
					let texPath = path.join(outDir, texFile);
					let matName = 'mat_equip_' + texFileDataID;

					const fileName = listfile.getByID(texFileDataID);
					if (fileName !== undefined) {
						matName = 'mat_' + path.basename(fileName.toLowerCase(), '.blp');
						if (config.removePathSpaces)
							matName = matName.replace(/\s/g, '');
					}

					if (config.enableSharedTextures && fileName !== undefined) {
						const sharedFileName = ExportHelper.replaceExtension(fileName, '.png');
						texPath = ExportHelper.getExportPath(sharedFileName);
						texFile = path.relative(outDir, texPath);
					}

					if ((config.overwriteFiles || !await generics.fileExists(texPath))
						&& await write_texture(helper, texFileDataID, texPath, { mask: useAlpha ? 0b1111 : 0b0111 }))
						log.write('Exported equipment texture %d -> %s', texFileDataID, texPath);

					if (usePosix)
						texFile = ExportHelper.win32ToPosix(texFile);

					mtl.addMaterial(matName, texFile);
					validTextures.set(texFileDataID, { matName, matPathRelative: texFile, matPath: texPath });
					fileManifest?.push({ type: 'PNG', fileDataID: texFileDataID, file: texPath });
				} catch (e) {
					recorder.warn('Failed to export equipment texture %d: %s', texFileDataID, e.message);
				}
			}
		}

		// add equipment meshes
		const equip_name = get_equipment_name(equip);
		let mesh_idx = 0;

		for (let mI = 0; mI < skin.subMeshes.length; mI++) {
			// check visibility via draw_calls if available
			const drawCall = renderer.draw_calls?.[mI];
			if (drawCall && (!drawCall.visible || renderer.isUnusedEffect?.(drawCall)))
				continue;

			const mesh = skin.subMeshes[mI];
			const verts = new Array(mesh.triangleCount);
			for (let vI = 0; vI < mesh.triangleCount; vI++)
				verts[vI] = skin.indices[skin.triangles[mesh.triangleStart + vI]];

			// find texture for this submesh
			const texUnit = skin.textureUnits.find(tex => tex.skinSectionIndex === mI);
			const texInfo = texUnit && validTextures.get(get_equipment_texture(m2, m2.textureCombos[texUnit.textureComboIndex], equip));

			const meshName = `${equip_name}_${mesh_idx++}`;
			obj.addMesh(meshName, verts, texInfo?.matName ?? null);
		}

		log.write('Added equipment meshes for slot %d (item %d)', slot_id, item_id);
	}

	/**
	 * Export equipment model geometry to STL.
	 * @private
	 */
	async _exportEquipmentToSTL(stl, equip, helper) {
		const { slot_id, item_id, renderer, vertices, normals } = equip;

		if (!renderer?.m2)
			return;

		const m2 = renderer.m2;
		await m2.load();

		const skin = await m2.getSkin(0);
		if (!skin)
			return;

		// append geometry to STL
		stl.appendGeometry(vertices, normals);

		// add equipment meshes
		const equip_name = get_equipment_name(equip);
		let mesh_idx = 0;

		for (let mI = 0; mI < skin.subMeshes.length; mI++) {
			// check visibility via draw_calls if available
			const drawCall = renderer.draw_calls?.[mI];
			if (drawCall && (!drawCall.visible || renderer.isUnusedEffect?.(drawCall)))
				continue;

			const mesh = skin.subMeshes[mI];
			const verts = new Array(mesh.triangleCount);
			for (let vI = 0; vI < mesh.triangleCount; vI++)
				verts[vI] = skin.indices[skin.triangles[mesh.triangleStart + vI]];

			const meshName = `${equip_name}_${mesh_idx++}`;
			stl.addMesh(meshName, verts);
		}

		log.write('Added equipment STL meshes for slot %d (item %d)', slot_id, item_id);
	}

	/**
	 * Get the second UV layer for the Blender extension, if there are textures which use it. This
	 * layer is not part of OBJ files by default.
	 * @private
	 * @param {Skin} skin
	 * @param {OBJWriter} obj
	 * @returns {object|undefined} Encoded array with an entry for each vertex in the OBJ.
	 */
	_getVertexData(skin, obj) {
		if (obj.uvs.length > 1 || !skin.textureUnits.some(unit => ShaderMapper.getVertexShader(unit.textureCount, unit.shaderID)?.includes('T2')))
			return undefined;

		const indices = obj.getVertexIndices();
		const uv = new Float32Array(indices.length * 2);
		indices.forEach((index, i) => {
			// equipment is after the vertices of the model, and does not have this layer
			uv[i * 2] = this.m2.uv2[index * 2] ?? 0;
			uv[i * 2 + 1] = 1 - (this.m2.uv2[index * 2 + 1] ?? 0);
		});

		return { vertices: indices.length, uv: Buffer.from(uv.buffer).toString('base64') };
	}

	/**
	 * Export the M2 model as a WaveFront OBJ.
	 * @param {string} out
	 * @param {boolean} exportCollision
	 * @param {ExportHelper} helper
	 * @param {Array} fileManifest
	 * @param {boolean} split_geosets - Export a file for each geoset and equipped item instead.
	 * @returns {Promise<Array<string>|undefined>} Paths of the OBJ files, unless cancelled.
	 */
	async exportAsOBJ(out, exportCollision = false, helper, fileManifest, split_geosets = false) {
		await this.m2.load();
		const skin = await this.m2.getSkin(0);

		const config = core.config;
		const exportMeta = core.config.exportM2Meta || ExportHelper.stagingDirectory !== null;
		const exportBones = core.config.exportM2Bones;

		const mtl = new MTLWriter(ExportHelper.replaceExtension(out, '.mtl'));

		const outDir = path.dirname(out);

		// Use internal M2 name or fallback to the OBJ file name.
		const model_name = path.basename(out, '.obj');

		log.write('Exporting M2 model %s as OBJ: %s', model_name, out);

		const create_obj = (file) => {
			const obj = new OBJWriter(file);
			obj.flip_uvs = true;
			obj.setName(path.basename(file, '.obj'));
			return obj;
		};

		const create_model_obj = (file) => {
			const obj = create_obj(file);

			// verts, normals, UVs - use posed geometry if available
			obj.setVertArray(this.posedVertices ?? this.shapedVertices ?? this.m2.vertices);
			obj.setNormalArray(this.posedNormals ?? this.shapedNormals ?? this.m2.normals);
			obj.addUVArray(this.m2.uv);

			if (core.config.modelsExportUV2 || ExportHelper.stagingDirectory !== null)
				obj.addUVArray(this.m2.uv2);

			return obj;
		};

		const objs = new Map();
		if (!split_geosets)
			objs.set(out, create_model_obj(out));

		// everything goes in the same file unless geosets are split.
		const get_obj = (name, create) => {
			const file = split_geosets ? path.join(outDir, model_name + '_' + ExportHelper.sanitizeFilename(name) + '.obj') : out;
			if (!objs.has(file))
				objs.set(file, create(file));

			return objs.get(file);
		};

		// Textures
		const validTextures = await this.exportTextures(outDir, false, mtl, helper, false, false, model_name);
		for (const [texFileDataID, texInfo] of validTextures)
			fileManifest?.push({ type: 'PNG', fileDataID: texFileDataID, file: texInfo.matPath });

		// Abort if the export has been cancelled.
		if (helper.isCancelled())
			return;

		// Export bone data to a separate JSON file due to the excessive size.
		// A normal meta-data file is around 8kb without bones, 65mb with bones.
		if (exportBones) {
			const json = new JSONWriter(ExportHelper.replaceExtension(out, '_bones.json'));

			if (this.m2.skeletonFileID) {
				const skel_file = await core.view.casc.getFile(this.m2.skeletonFileID);
				const skel = new SKELLoader(skel_file);
	
				await skel.load();
	
				if (skel.parent_skel_file_id > 0) {
					const parent_skel_file = await core.view.casc.getFile(skel.parent_skel_file_id);
					const parent_skel = new SKELLoader(parent_skel_file);
					await parent_skel.load();
	
					json.addProperty('bones', parent_skel.bones);
				} else {
					json.addProperty('bones', skel.bones);
				}
	
			} else {
				json.addProperty('bones', this.m2.bones);
			}

			json.addProperty('boneWeights', this.m2.boneWeights);
			json.addProperty('boneIndicies', this.m2.boneIndices);

			await json.write(config.overwriteFiles);
		}

		let json;
		if (exportMeta) {
			json = new JSONWriter(ExportHelper.replaceExtension(out, '.json'));

			// Clone the submesh array and add a custom 'enabled' property
			// to indicate to external readers which submeshes are not included
			// in the actual geometry file.
			const subMeshes = Array(skin.subMeshes.length);
			for (let i = 0, n = subMeshes.length; i < n; i++) {
				subMeshes[i] = Object.assign({ enabled: this._isMeshEnabled(skin, i) }, skin.subMeshes[i]);
			}

			// Clone M2 textures array and expand the entries to include internal
			// and external paths/names for external convenience. GH-208
			const textures = new Array(this.m2.textures.length);
			for (let i = 0, n = textures.length; i < n; i++) {
				const texture = this.m2.textures[i];
				const textureEntry = validTextures.get(texture.fileDataID);

				textures[i] = Object.assign({
					fileNameInternal: listfile.getByID(texture.fileDataID),
					fileNameExternal: textureEntry?.matPathRelative,
					mtlName: textureEntry?.matName
				}, texture);
			}

			json.addProperty('fileType', 'm2');
			json.addProperty('fileDataID', this.fileDataID);
			json.addProperty('fileName', listfile.getByID(this.fileDataID));
			json.addProperty('internalName', this.m2.name);
			json.addProperty('textures', textures);
			json.addProperty('textureTypes', this.m2.textureTypes);
			json.addProperty('materials', this.m2.materials);
			json.addProperty('textureCombos', this.m2.textureCombos);
			json.addProperty('skeletonFileID', this.m2.skeletonFileID);
			json.addProperty('boneFileIDs', this.m2.boneFileIDs);
			json.addProperty('animFileIDs', this.m2.animFileIDs);
			json.addProperty('colors', this.m2.colors);
			json.addProperty('textureWeights', this.m2.textureWeights);
			json.addProperty('transparencyLookup', this.m2.transparencyLookup);
			json.addProperty('standAnimation', Math.max(this.m2.animations?.findIndex(e => e.id === 0 && e.variationIndex === 0) ?? 0, 0));
			json.addProperty('textureTransforms', this.m2.textureTransforms);
			json.addProperty('textureTransformsLookup', this.m2.textureTransformsLookup);
			json.addProperty('boundingBox', this.m2.boundingBox);
			json.addProperty('boundingSphereRadius', this.m2.boundingSphereRadius);
			json.addProperty('collisionBox', this.m2.collisionBox);
			json.addProperty('collisionSphereRadius', this.m2.collisionSphereRadius);
			json.addProperty('skin', {
				subMeshes: subMeshes,
				textureUnits: skin.textureUnits,
				fileName: skin.fileName,
				fileDataID: skin.fileDataID
			});
		}

		// Faces
		for (let mI = 0, mC = skin.subMeshes.length; mI < mC; mI++) {
			// Skip geosets that are not enabled.
			if (!this._isMeshEnabled(skin, mI))
				continue;

			const mesh = skin.subMeshes[mI];
			const verts = new Array(mesh.triangleCount);
			for (let vI = 0; vI < mesh.triangleCount; vI++)
				verts[vI] = skin.indices[skin.triangles[mesh.triangleStart + vI]];

			let texture = null;
			const texUnit = skin.textureUnits.find(tex => tex.skinSectionIndex === mI);
			if (texUnit)
				texture = this.m2.textures[this.m2.textureCombos[texUnit.textureComboIndex]];

			let matName;
			if (texture?.fileDataID > 0 && validTextures.has(texture.fileDataID))
				matName = validTextures.get(texture.fileDataID).matName;

			if (texUnit && this.dataTextures.has(this.m2.textureTypes[this.m2.textureCombos[texUnit.textureComboIndex]])) {
				const dataTextureKey = 'data-' + this.m2.textureTypes[this.m2.textureCombos[texUnit.textureComboIndex]];
				if (validTextures.has(dataTextureKey))
					matName = validTextures.get(dataTextureKey).matName;
			}

			// a geoset can have several meshes, for example with different textures.
			const geoset_name = GeosetMapper.getGeosetName(mI, mesh.submeshID);
			const obj = get_obj(geoset_name, create_model_obj);
			obj.addMesh(geoset_name, verts, matName);
		}

		// export equipment models if present
		if (this.equipmentModels && this.equipmentModels.length > 0) {
			for (const equip of this.equipmentModels) {
				if (helper.isCancelled())
					return;

				// items can have several models, such as those of each shoulder.
				const obj = get_obj(get_equipment_name(equip), create_obj);
				await this._exportEquipmentToOBJ(obj, mtl, outDir, equip, validTextures, helper, fileManifest);
			}
		}

		for (const [file, obj] of objs) {
			// equipment can be entirely hidden.
			if (split_geosets && obj.meshes.length === 0) {
				objs.delete(file);
				continue;
			}

			if (!mtl.isEmpty)
				obj.setMaterialLibrary(path.basename(mtl.out));

			await obj.write(config.overwriteFiles);
			fileManifest?.push({ type: 'OBJ', fileDataID: this.fileDataID, file: obj.out });
		}

		if (json) {
			if (!split_geosets)
				json.addProperty('vertexData', this._getVertexData(skin, objs.get(out)));

			await json.write(config.overwriteFiles);
			fileManifest?.push({ type: 'META', fileDataID: this.fileDataID, file: json.out });
		}

		await mtl.write(config.overwriteFiles);
		fileManifest?.push({ type: 'MTL', fileDataID: this.fileDataID, file: mtl.out });

		if (exportCollision) {
			const phys = new OBJWriter(ExportHelper.replaceExtension(out, '.phys.obj'));
			// normals are left out, as they are for triangles rather than vertices.
			phys.setVertArray(this.m2.collisionPositions);
			phys.addMesh('Collision', this.m2.collisionIndices);

			await phys.write(config.overwriteFiles);
			fileManifest?.push({ type: 'PHYS_OBJ', fileDataID: this.fileDataID, file: phys.out });
		}

		return [...objs.keys()];
	}

	/**
	 * Export the M2 model as an STL file.
	 * @param {string} out
	 * @param {boolean} exportCollision
	 * @param {ExportHelper} helper
	 * @param {Array} fileManifest
	 */
	async exportAsSTL(out, exportCollision = false, helper, fileManifest) {
		await this.m2.load();
		const skin = await this.m2.getSkin(0);

		const config = core.config;

		const stl = new STLWriter(out);
		const model_name = path.basename(out, '.stl');
		stl.setName(model_name);

		log.write('Exporting M2 model %s as STL: %s', model_name, out);

		// verts, normals - use posed geometry if available
		stl.setVertArray(this.posedVertices ?? this.shapedVertices ?? this.m2.vertices);
		stl.setNormalArray(this.posedNormals ?? this.shapedNormals ?? this.m2.normals);

		// abort if the export has been cancelled
		if (helper.isCancelled())
			return;

		// faces
		for (let mI = 0, mC = skin.subMeshes.length; mI < mC; mI++) {
			// skip geosets that are not enabled
			if (!this._isMeshEnabled(skin, mI))
				continue;

			const mesh = skin.subMeshes[mI];
			const verts = new Array(mesh.triangleCount);
			for (let vI = 0; vI < mesh.triangleCount; vI++)
				verts[vI] = skin.indices[skin.triangles[mesh.triangleStart + vI]];

			stl.addMesh(GeosetMapper.getGeosetName(mI, mesh.submeshID), verts);
		}

		// export equipment models if present
		if (this.equipmentModels && this.equipmentModels.length > 0) {
			for (const equip of this.equipmentModels) {
				if (helper.isCancelled())
					return;

				await this._exportEquipmentToSTL(stl, equip, helper);
			}
		}

		await stl.write(config.overwriteFiles);
		fileManifest?.push({ type: 'STL', fileDataID: this.fileDataID, file: stl.out });

		if (exportCollision) {
			const phys = new STLWriter(ExportHelper.replaceExtension(out, '.phys.stl'));
			// normals are left out, as they are for triangles rather than vertices.
			phys.setVertArray(this.m2.collisionPositions);
			phys.addMesh('Collision', this.m2.collisionIndices);

			await phys.write(config.overwriteFiles);
			fileManifest?.push({ type: 'PHYS_STL', fileDataID: this.fileDataID, file: phys.out });
		}
	}

	/**
	 * Export the model as a raw M2 file, including related files
	 * such as textures, bones, animations, etc.
	 * @param {string} out 
	 * @param {ExportHelper} helper 
	 * @param {Array} [fileManifest]
	 */
	async exportRaw(out, helper, fileManifest) {
		const casc = core.view.casc;
		const config = core.config;

		const manifestFile = ExportHelper.replaceExtension(out, '.manifest.json');
		const manifest = new JSONWriter(manifestFile);

		manifest.addProperty('fileDataID', this.fileDataID);

		// Write the M2 file with no conversion.
		await this.m2.data.writeToFile(out);
		fileManifest?.push({ type: 'M2', fileDataID: this.fileDataID, file: out });

		// Only load M2 data if we need to export related files.
		if (config.modelsExportSkin || config.modelsExportSkel || config.modelsExportBone || config.modelsExportAnim)
			await this.m2.load();

		// Directory that relative files should be exported to.
		const outDir = path.dirname(out);

		// Write relative skin files.
		if (config.modelsExportSkin) {
			const textures = await this.exportTextures(outDir, true, null, helper);
			const texturesManifest = [];
			for (const [texFileDataID, texInfo] of textures) {
				texturesManifest.push({ fileDataID: texFileDataID, file: path.relative(outDir, texInfo.matPath) });
				fileManifest?.push({ type: 'BLP', fileDataID: texFileDataID, file: texInfo.matPath });
			}

			manifest.addProperty('textures', texturesManifest);

			const exportSkins = async (skins, typeName, manifestName) => {
				const skinsManifest = [];
				for (const skin of skins) {
					// Abort if the export has been cancelled.
					if (helper.isCancelled())
						return;
	
					const skinData = await casc.getFile(skin.fileDataID);

					let skinFile;
					if (config.enableSharedChildren)
						skinFile = ExportHelper.getExportPath(skin.fileName);
					else
						skinFile = path.join(outDir, path.basename(skin.fileName));
	
					await skinData.writeToFile(skinFile);
					skinsManifest.push({ fileDataID: skin.fileDataID, file: path.relative(outDir, skinFile) });
					fileManifest?.push({ type: typeName, fileDataID: skin.fileDataID, file: skinFile });
				}

				manifest.addProperty(manifestName, skinsManifest);
			};

			await exportSkins(this.m2.getSkinList(), 'SKIN', 'skins');
			await exportSkins(this.m2.lodSkins, 'LOD_SKIN', 'lodSkins');			
		}

		// Write relative skeleton files.
		if (config.modelsExportSkel && this.m2.skeletonFileID) {
			const skelData = await casc.getFile(this.m2.skeletonFileID);
			const skelFileName = listfile.getByID(this.m2.skeletonFileID);

			let skelFile;
			if (config.enableSharedChildren)
				skelFile = ExportHelper.getExportPath(skelFileName);
			else
				skelFile = path.join(outDir, path.basename(skelFileName));

			await skelData.writeToFile(skelFile);
			manifest.addProperty('skeleton', { fileDataID: this.m2.skeletonFileID, file: path.relative(outDir, skelFile) });
			fileManifest?.push({ type: 'SKEL', fileDataID: this.m2.skeletonFileID, file: skelFile });

			const skel = new SKELLoader(skelData);
			await skel.load();

			if (config.modelsExportAnim) {
				await skel.loadAnims();
				if (config.modelsExportAnim && skel.animFileIDs) {
					const animManifest = [];
					const animCache = new Set();
					for (const anim of skel.animFileIDs) {
						if (anim.fileDataID > 0 && !animCache.has(anim.fileDataID)) {
							const animData = await casc.getFile(anim.fileDataID);
							const animFileName = listfile.getByIDOrUnknown(anim.fileDataID, '.anim');
							
							let animFile;
							if (config.enableSharedChildren)
								animFile = ExportHelper.getExportPath(animFileName);
							else
								animFile = path.join(outDir, path.basename(animFileName));

							await animData.writeToFile(animFile);
							animManifest.push({ fileDataID: anim.fileDataID, file: path.relative(outDir, animFile), animID: anim.animID, subAnimID: anim.subAnimID });
							fileManifest?.push({ type: 'ANIM', fileDataID: anim.fileDataID, file: animFile });
							animCache.add(anim.fileDataID);
						}
					}

					manifest.addProperty('skelAnims', animManifest);
				}

				if (config.modelsExportBone && skel.boneFileIDs) {
					const boneManifest = [];
					for (let i = 0, n = skel.boneFileIDs.length; i < n; i++) {
						const boneFileID = skel.boneFileIDs[i];
						const boneData = await casc.getFile(boneFileID);
						const boneFileName = listfile.getByIDOrUnknown(boneFileID, '.bone');
		
						let boneFile;
						if (config.enableSharedChildren)
							boneFile = ExportHelper.getExportPath(boneFileName);
						else
							boneFile = path.join(outDir, path.basename(boneFileName));
		
						await boneData.writeToFile(boneFile);
						boneManifest.push({ fileDataID: boneFileID, file: path.relative(outDir, boneFile) });
						fileManifest?.push({ type: 'BONE', fileDataID: boneFileID, file: boneFile });
					}
		
					manifest.addProperty('skelBones', boneManifest);
				}
			}

			if (skel.parent_skel_file_id > 0) {
				const parentSkelData = await core.view.casc.getFile(skel.parent_skel_file_id);
				const parentSkelFileName = listfile.getByID(skel.parent_skel_file_id);
	
				let parentSkelFile;
				if (config.enableSharedChildren)
					parentSkelFile = ExportHelper.getExportPath(parentSkelFileName);
				else
					parentSkelFile = path.join(outDir, path.basename(parentSkelFileName));
	
				await parentSkelData.writeToFile(parentSkelFile);
	
				manifest.addProperty('parentSkeleton', { fileDataID: skel.parent_skel_file_id, file: path.relative(outDir, parentSkelFile) });
				fileManifest?.push({ type: 'PARENT_SKEL', fileDataID: skel.parent_skel_file_id, file: parentSkelFile });
	
				const parentSkel = new SKELLoader(parentSkelData);
				await parentSkel.load();

				if (config.modelsExportAnim) {
					await parentSkel.loadAnims();
					if (config.modelsExportAnim && parentSkel.animFileIDs) {
						const animManifest = [];
						const animCache = new Set();
						for (const anim of parentSkel.animFileIDs) {
							if (anim.fileDataID > 0 && !animCache.has(anim.fileDataID)) {
								const animData = await casc.getFile(anim.fileDataID);
								const animFileName = listfile.getByIDOrUnknown(anim.fileDataID, '.anim');
								
								let animFile;
								if (config.enableSharedChildren)
									animFile = ExportHelper.getExportPath(animFileName);
								else
									animFile = path.join(outDir, path.basename(animFileName));
	
								await animData.writeToFile(animFile);
								animManifest.push({ fileDataID: anim.fileDataID, file: path.relative(outDir, animFile), animID: anim.animID, subAnimID: anim.subAnimID });
								fileManifest?.push({ type: 'ANIM', fileDataID: anim.fileDataID, file: animFile });
								animCache.add(anim.fileDataID);
							}
						}
	
						manifest.addProperty('parentSkelAnims', animManifest);
					}
				}

				if (config.modelsExportBone && parentSkel.boneFileIDs) {
					const boneManifest = [];
					for (let i = 0, n = parentSkel.boneFileIDs.length; i < n; i++) {
						const boneFileID = parentSkel.boneFileIDs[i];
						const boneData = await casc.getFile(boneFileID);
						const boneFileName = listfile.getByIDOrUnknown(boneFileID, '.bone');
		
						let boneFile;
						if (config.enableSharedChildren)
							boneFile = ExportHelper.getExportPath(boneFileName);
						else
							boneFile = path.join(outDir, path.basename(boneFileName));
		
						await boneData.writeToFile(boneFile);
						boneManifest.push({ fileDataID: boneFileID, file: path.relative(outDir, boneFile) });
						fileManifest?.push({ type: 'BONE', fileDataID: boneFileID, file: boneFile });
					}
		
					manifest.addProperty('parentSkelBones', boneManifest);
				}
			}
		}

		// Write relative bone files.
		if (config.modelsExportBone && this.m2.boneFileIDs) {
			const boneManifest = [];
			for (let i = 0, n = this.m2.boneFileIDs.length; i < n; i++) {
				const boneFileID = this.m2.boneFileIDs[i];
				const boneData = await casc.getFile(boneFileID);
				const boneFileName = listfile.getByIDOrUnknown(boneFileID, '.bone');

				let boneFile;
				if (config.enableSharedChildren)
					boneFile = ExportHelper.getExportPath(boneFileName);
				else
					boneFile = path.join(outDir, path.basename(boneFileName));

				await boneData.writeToFile(boneFile);
				boneManifest.push({ fileDataID: boneFileID, file: path.relative(outDir, boneFile) });
				fileManifest?.push({ type: 'BONE', fileDataID: boneFileID, file: boneFile });
			}

			manifest.addProperty('bones', boneManifest);
		}

		// Write relative animation files.
		if (config.modelsExportAnim && this.m2.animFileIDs) {
			const animManifest = [];
			const animCache = new Set();
			for (const anim of this.m2.animFileIDs) {
				if (anim.fileDataID > 0 && !animCache.has(anim.fileDataID)) {
					const animData = await casc.getFile(anim.fileDataID);
					const animFileName = listfile.getByIDOrUnknown(anim.fileDataID, '.anim');
					
					let animFile;
					if (config.enableSharedChildren)
						animFile = ExportHelper.getExportPath(animFileName);
					else
						animFile = path.join(outDir, path.basename(animFileName));

					await animData.writeToFile(animFile);
					animManifest.push({ fileDataID: anim.fileDataID, file: path.relative(outDir, animFile), animID: anim.animID, subAnimID: anim.subAnimID });
					fileManifest?.push({ type: 'ANIM', fileDataID: anim.fileDataID, file: animFile });
					animCache.add(anim.fileDataID);
				}
			}

			manifest.addProperty('anims', animManifest);
		}

		await manifest.write();
	}
}

module.exports = M2Exporter;