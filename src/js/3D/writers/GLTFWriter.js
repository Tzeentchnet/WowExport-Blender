/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>, Marlamin <marlamin@marlamin.com>
	License: MIT

	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */
const util = require('util');
const fsp = require('fs').promises;
const path = require('path');
const core = require('../../core');
const recorder = require('../../export-recorder');
const generics = require('../../generics');
const ExportHelper = require('../../casc/export-helper');
const BufferWrapper = require('../../buffer');
const BoneMapper = require('../BoneMapper');
const AttachmentMapper = require('../AttachmentMapper');
const AnimMapper = require('../AnimMapper');
const EventMapper = require('../EventMapper');
const { NO_GLOBAL_SEQUENCE } = require('../loaders/M2Generics');
const log = require('../../log');

// See https://gist.github.com/mhenry07/e31d8c94db91fb823f2eed2fc1b43f15
const GLTF_ARRAY_BUFFER = 0x8892;
const GLTF_ELEMENT_ARRAY_BUFFER = 0x8893;

const GLTF_UNSIGNED_BYTE = 0x1401;
const GLTF_UNSIGNED_SHORT = 0x1403;
const GLTF_UNSIGNED_INT = 0x1405;
const GLTF_FLOAT = 0x1406;

const GLTF_TRIANGLES = 0x0004;

// How the tracks of a bone are exported. Interpolation above linear is not supported.
const BONE_CHANNELS = [
	{ track: 'translation', name: 'TRANS', type: 'VEC3', stride: 3 },
	{ track: 'rotation', name: 'ROT', type: 'VEC4', stride: 4 },
	{ track: 'scale', name: 'SCALE', type: 'VEC3', stride: 3 }
];

const MAX_INTERPOLATION = 1;

// Flags of bones which face the camera, either completely or by only turning around one of their axes.
const BONE_BILLBOARDS = [[0x8, 'spherical'], [0x10, 'x'], [0x20, 'y'], [0x40, 'z']];

/**
 * Get how a bone faces the camera, for inclusion in the extras of its node.
 * @param {number} flags
 * @returns {string|undefined} "spherical" or the axis it turns around, undefined for most bones.
 */
const get_billboard = flags => BONE_BILLBOARDS.find(([flag]) => (flags & flag) !== 0)?.[1];

/**
 * Calculate the minimum/maximum values of an array buffer.
 * @param {Array} values 
 * @param {number} stride 
 * @param {object} target 
 */
function calculate_min_max(values, stride, target) {
	const min = target.min = Array(stride);
	const max = target.max = Array(stride);

	for (let i = 0; i < values.length; i += stride) {
		for (let ofs = 0; ofs < stride; ofs++) {
			const currentMin = min[ofs];
			const currentMax = max[ofs];
			const value = values[i + ofs];

			if (currentMin === undefined || value < currentMin)
				min[ofs] = value;
			
			if (currentMax === undefined || value > currentMax)
				max[ofs] = value;
		}
	}
}

/**
 * Transform Vec3 to Mat4x4
 * @param {Array} Vector3
 * @returns {Array} Mat4x4
 */
function vec3_to_mat4x4(v) {
	return [
		1, 0, 0, 0,
		0, 1, 0, 0,
		0, 0, 1, 0,
		v[0] * -1, v[1] * -1, v[2] * -1, 1
	];
}

/**
 * glTF has no equivalent for most of the game's blend modes and shaders, so they
 * are attached to meshes as application-specific data (used by the Blender extension).
 * @param {object} mesh
 * @returns {object|undefined}
 */
function get_mesh_extras(mesh) {
	if (!mesh.renderState && !mesh.skinImages && !mesh.wmoState)
		return undefined;

	return { wow_export: mesh.renderState, wow_export_skins: mesh.skinImages, wow_export_wmo: mesh.wmoState };
}

/**
 * Check if a track loops on its own, no matter which animation is playing.
 * @param {object} track
 * @returns {boolean}
 */
function is_looping(track) {
	return track.globalSeq !== NO_GLOBAL_SEQUENCE && track.timestamps[0]?.length > 0;
}

/**
 * Get the keyframes of a looping track. Many of them never change, these only need the first.
 * @param {object} track
 * @returns {{ timestamps: number[], values: Array<number[]> }}
 */
function get_loop_keyframes(track) {
	const timestamps = track.timestamps[0];
	const values = track.values[0];
	if (values.every(value => is_equal(value, values[0])))
		return { timestamps: [0], values: [values[0]] };

	return { timestamps, values };
}

/**
 * @param {number[]} a
 * @param {number[]} b
 * @returns {boolean}
 */
function is_equal(a, b) {
	return a.every((v, i) => v === b[i]);
}

/**
 * Interpolate between two values, vectors with four components are rotations.
 * @param {number[]} a
 * @param {number[]} b
 * @param {number} t
 * @returns {number[]}
 */
function interpolate(a, b, t) {
	const is_rotation = a.length === 4;
	const sign = is_rotation && a.reduce((sum, v, i) => sum + v * b[i], 0) < 0 ? -1 : 1;
	const result = Array.from(a, (v, i) => v * (1 - t) + b[i] * sign * t);
	if (!is_rotation)
		return result;

	const length = Math.hypot(...result) || 1;
	return result.map(v => v / length);
}

/**
 * Get the rotation of a camera, which in glTF looks along -Z with +Y as up.
 * @param {number[]} position
 * @param {number[]} target
 * @returns {number[]}
 */
function look_at(position, target) {
	const x = target[0] - position[0];
	const y = target[1] - position[1];
	const z = target[2] - position[2];

	// turn around the vertical axis, and then up or down
	const yaw = Math.atan2(-x, -z) / 2;
	const pitch = Math.atan2(y, Math.hypot(x, z)) / 2;

	return [
		Math.cos(yaw) * Math.sin(pitch),
		Math.sin(yaw) * Math.cos(pitch),
		-Math.sin(yaw) * Math.sin(pitch),
		Math.cos(yaw) * Math.cos(pitch)
	];
}

/**
 * Repeat the keyframes of a looping track for as long as an animation takes.
 * @param {object} track
 * @param {number} loop - Duration of the loop, in milliseconds.
 * @param {number} duration - Duration of the animation, in milliseconds.
 * @returns {{ timestamps: number[], values: Array<number[]> }}
 */
function repeat_loop(track, loop, duration) {
	const { timestamps: loop_timestamps, values: loop_values } = get_loop_keyframes(track);
	if (loop_timestamps.length === 1 || !(loop > 0) || !(duration > 0))
		return { timestamps: [0], values: [loop_values[0]] };

	const timestamps = [];
	const values = [];
	for (let start = 0; start < duration; start += loop) {
		for (let i = 0; i < loop_timestamps.length; i++) {
			const time = start + loop_timestamps[i];
			const last = timestamps.length - 1;

			if (time > duration) {
				if (i > 0 && track.interpolation > 0 && timestamps[last] < duration) {
					timestamps.push(duration);
					values.push(interpolate(values[last], loop_values[i], (duration - timestamps[last]) / (time - timestamps[last])));
				}

				return { timestamps, values };
			}

			if (last >= 0 && time <= timestamps[last]) {
				if (is_equal(loop_values[i], values[last]))
					continue;

				// The loop does not end how it starts. Keyframes can not be at the same time.
				timestamps[last] = Math.max(time - 1, ((timestamps[last - 1] ?? 0) + time) / 2);
			}

			timestamps.push(time);
			values.push(loop_values[i]);
		}
	}

	return { timestamps, values };
}

/**
 * Get what glTF has no place for about an animation, for use by the Blender extension.
 * Times are in seconds and bones are indices of the joints of the skin.
 * @param {object} animation
 * @param {Array<{ id: string, data: number, bone: number, time: number }>} [events]
 * @param {number} bone_count
 * @returns {object}
 */
function get_animation_extras(animation, events, bone_count) {
	return {
		wow_export: {
			duration: animation.duration / 1000,
			moveSpeed: animation.movespeed,
			blendIn: animation.blendTimeIn / 1000,
			blendOut: animation.blendTimeOut / 1000,
			events: events?.map(({ id, data, bone, time }) => ({
				id,
				name: EventMapper.get_event_name(id),
				time: time / 1000,
				data,
				bone: bone < bone_count ? bone : undefined
			}))
		}
	};
}

/**
 * Remove animations without any keyframes, which glTF does not allow. Most items only have such, as
 * they list those of whoever wears them. When worn, armor follows the skeleton of the character, so
 * it does not need them. Those which only change surfaces are kept for the Blender extension.
 * @param {object} root
 */
function remove_empty_animations(root) {
	const tracks = root.extras?.wow_export.tracks ?? [];
	const is_used = root.animations.map(({ channels }, i) => channels.length > 0 || tracks.some(track => track.animations?.[i]));
	const filter = list => list.filter((_, i) => is_used[i]);

	root.animations = is_used.includes(true) ? filter(root.animations) : undefined;

	// surfaces have their keyframes in the same order
	if (tracks.length > 0)
		root.extras.wow_export.tracks = tracks.map(track => track.animations ? { ...track, animations: filter(track.animations) } : track);
}

class GLTFWriter {
	/**
	 * Construct a new GLTF writer instance.
	 * @param {string} out
	 * @param {string} name
	 */
	constructor(out, name) {
		this.out = out;
		this.name = name;

		this.vertices = [];
		this.normals = [];
		this.uvs = [];
		this.boneWeights = [];
		this.boneIndices = [];
		this.bones = [];
		this.inverseBindMatrices = [];
		this.animations = [];
		this.animation_events = [];
		this.glow_strength = null;
		this.baked_light = null;
		this.global_loops = [];

		this.textures = new Map();
		this.texture_buffers = new Map();
		this.meshes = [];

		// equipment models to append
		this.equipment_models = [];

		this.attachments = [];
		this.emitters = [];
		this.cameras = [];

		this.skins = null;
		this.scale = 1;
		this.surface_tracks = [];
	}

	/**
	 * Set the size of the whole model.
	 * @param {number} scale
	 */
	setScale(scale) {
		this.scale = scale;
	}

	/**
	 * Set the tracks which the render state of meshes refers to, see SurfaceTracks.
	 * @param {object[]} tracks
	 */
	setSurfaceTracks(tracks) {
		this.surface_tracks = tracks;
	}

	/**
	 * Set the skins which can be chosen between, see the skinImages of meshes. This is only for the
	 * Blender extension, other software would show the geosets of all skins at once.
	 * @param {string[]} names
	 * @param {number} selected
	 */
	setSkins(names, selected) {
		this.skins = { skins: names, selected };
	}

	/**
	 * Set the texture map used for this writer.
	 * @param {Map} textures
	 */
	setTextureMap(textures) {
		this.textures = textures;
	}

	/**
	 * Set the texture buffers for embedding in GLB.
	 * @param {Map} texture_buffers
	 */
	setTextureBuffers(texture_buffers) {
		this.texture_buffers = texture_buffers;
	}

	/**
	 * Set the bones array for this writer.
	 * @param {Array} bones 
	 */
	setBonesArray(bones) {
		this.bones = bones;
	}

	/**
	 * Set the vertices array for this writer.
	 * @param {Array} vertices 
	 */
	setVerticesArray(vertices) {
		this.vertices = vertices;
	}

	/**
	 * Set the normals array for this writer.
	 * @param {Array} normals 
	 */
	setNormalArray(normals) {
		this.normals = normals;
	}

	/**
	 * Add a UV array for this writer.
	 * @param {Array} uvs
	 */
	addUVArray(uvs) {
		this.uvs.push(uvs);
	}

	/**
	 * Set the bone weights array for this writer.
	 * @param {Array} boneWeights 
	 */
	setBoneWeightArray(boneWeights) {
		this.boneWeights = boneWeights;
	}

	/**
	 * Set the bone indicies array for this writer.
	 * @param {Array} boneIndices
	 */
	setBoneIndexArray(boneIndices) {
		this.boneIndices = boneIndices;
	}

	/**
	 * Set the animations array for this writer.
	 * @param {Array} animations
	 */
	setAnimations(animations) {
		this.animations = animations;
	}

	/**
	 * Set how long the loops of tracks which are not part of an animation take.
	 * @param {number[]} loops - Durations in milliseconds.
	 */
	setGlobalLoops(loops) {
		this.global_loops = loops;
	}

	/**
	 * Set what happens during each of the animations, such as footsteps.
	 * @param {Array<Array<{ id: string, data: number, bone: number, time: number }>>} events - Time is in milliseconds.
	 */
	setAnimationEvents(events) {
		this.animation_events = events;
	}

	/**
	 * Set the attachment points for this writer, which are exported as nodes without a mesh.
	 * @param {Array} attachments - Array of {id, bone, position}, in the space of the model.
	 */
	setAttachments(attachments) {
		this.attachments = attachments;
	}

	/**
	 * Set the particle emitters, which are exported as nodes with their settings.
	 * @param {Array<{ bone: number, position: number[], info: object }>} emitters - In the space of the model.
	 */
	setParticleEmitters(emitters) {
		this.emitters = emitters;
	}

	/**
	 * Set the cameras for this writer.
	 * @param {Array<{ type: number, name: string, position: number[], target: number[], near: number, far: number, fov: number, aspect: number }>} cameras
	 */
	setCameras(cameras) {
		this.cameras = cameras;
	}

	/**
	 * Get the keyframes of a bone during an animation. Animations which do not scale the bone
	 * themselves use its scale from the first animation, which is what sizes attached equipment
	 * correctly.
	 * @param {object} bone
	 * @param {string} name - Name of the track.
	 * @param {number} animation_index
	 * @returns {{ timestamps: number[], values: Array<number[]> }}
	 */
	_get_keyframes(bone, name, animation_index) {
		const track = bone[name];
		if (is_looping(track))
			return repeat_loop(track, this.global_loops[track.globalSeq], this.animations[animation_index]?.duration);

		const timestamps = track.timestamps[animation_index];
		if (timestamps?.length > 0)
			return { timestamps, values: track.values[animation_index] };

		const fallback = name === 'scale' ? track.values[0]?.[0] : undefined;
		if (fallback === undefined || fallback.every(v => v === 1))
			return { timestamps: [], values: [] };

		return { timestamps: [0], values: [fallback] };
	}

	/**
	 * Get the bones to pose when there are no animations. Points such as the hands are not at
	 * their position until bones are animated, which are otherwise also what gives equipment its
	 * size. Bones which affect the model itself are not included, so it remains in its rest pose.
	 * @returns {Set<number>}
	 */
	_get_posed_bones() {
		const deforming = new Set();
		for (const { boneIndices, boneWeights } of [this, ...this.equipment_models]) {
			for (let i = 0; i < (boneWeights?.length ?? 0); i++) {
				if (boneWeights[i] === 0)
					continue;

				let index = boneIndices[i];
				while (this.bones[index] && !deforming.has(index)) {
					deforming.add(index);
					index = this.bones[index].parentBone;
				}
			}
		}

		const posed = new Set();
		for (const attachment of [...this.attachments, ...this.equipment_models.map(e => e.attachment)]) {
			let index = attachment?.bone ?? -1;
			while (this.bones[index] && !deforming.has(index)) {
				posed.add(index);
				index = this.bones[index].parentBone;
			}
		}

		return posed;
	}

	/**
	 * Add a mesh to this writer.
	 * @param {string} name
	 * @param {Array} triangles
	 * @param {string} matName
	 * @param {object} [renderState] Game render state, written as glTF extras.
	 * @param {object} [surface] Transparency and sidedness, see get_surface().
	 * @param {Array<number[]|null>} [skinImages] Images used by each skin, null for skins without this mesh.
	 * @param {object} [wmoState] Render state for the shaders of WMOs, which are not those of other models.
	 */
	addMesh(name, triangles, matName, renderState, surface, skinImages, wmoState) {
		this.meshes.push({ name, triangles, matName, renderState, surface, skinImages, wmoState });
	}

	/**
	 * Set how bright the glows of a WMO are at each vertex, written as application-specific attribute.
	 * @param {number[]} values - From 0 to 1.
	 */
	setGlowStrength(values) {
		this.glow_strength = values;
	}

	/**
	 * Set the light which is baked into a WMO, written as application-specific attribute.
	 * @param {Float32Array} values - RGB for each vertex, where 1 is a texture at its own brightness.
	 */
	setBakedLight(values) {
		this.baked_light = values;
	}

	/**
	 * Get the glTF material properties closest to how the game blends a surface.
	 * There are none for additive and multiplicative blending, which are only transparent.
	 * @param {number} blend_mode - 0 is opaque and 1 is alpha key, for both M2 and WMO.
	 * @param {boolean} two_sided
	 * @param {number} alpha_cutoff - Used by alpha key.
	 * @returns {object}
	 */
	static get_surface(blend_mode, two_sided, alpha_cutoff) {
		const surface = {};
		if (blend_mode === 1) {
			surface.alphaMode = 'MASK';
			surface.alphaCutoff = alpha_cutoff;
		} else if (blend_mode > 1) {
			surface.alphaMode = 'BLEND';
		}

		if (two_sided)
			surface.doubleSided = true;

		return surface;
	}

	/**
	 * Add an equipment model to be exported alongside the main model.
	 * Equipment shares the main model's skeleton via bone index remapping.
	 * @param {object} equip - Equipment data
	 * @param {string} equip.name - Equipment name for mesh naming
	 * @param {Float32Array} equip.vertices - Vertex positions
	 * @param {Float32Array} equip.normals - Vertex normals
	 * @param {Float32Array} equip.uv - UV coordinates
	 * @param {Float32Array} equip.uv2 - Secondary UV coordinates (optional)
	 * @param {Uint8Array} equip.boneIndices - Bone indices (remapped to char skeleton)
	 * @param {Uint8Array} equip.boneWeights - Bone weights
	 * @param {Array} equip.meshes - Array of {name, triangles, matName, renderState, surface}
	 * @param {object} [equip.attachment] - Bone index and position of the attachment point (non-skinned equipment)
	 */
	addEquipmentModel(equip) {
		this.equipment_models.push(equip);
	}

	async write(overwrite = true, format = 'gltf') {
		const outGLTF = ExportHelper.replaceExtension(this.out, format === 'glb' ? '.glb' : '.gltf');
		const outBIN = ExportHelper.replaceExtension(this.out, '.bin');

		const out_dir = path.dirname(outGLTF);
		const use_absolute = core.config.enableAbsoluteGLTFPaths;

		// If overwriting is disabled, check file existence.
		if (!overwrite && await generics.fileExists(outGLTF))
			return;

		if (!overwrite && format === 'gltf' && await generics.fileExists(outBIN))
			return;

		const manifest = nw.App.manifest;
		const root = {
			asset: {
				version: '2.0',
				generator: util.format('wow.export v%s %s [%s]', manifest.version, manifest.flavour, manifest.guid)
			},
			nodes: [
				{
					name: this.name,
					scale: this.scale === 1 ? undefined : Array(3).fill(this.scale),
					children: []
				}
			],
			scenes: [
				{
					name: this.name + '_Scene',
					nodes: [0]
				}
			],
			buffers: [
				{
					byteLength: 0
				}
			],
			bufferViews: [
				{
					// Vertices ARRAY_BUFFER
					buffer: 0,
					byteLength: 0,
					byteOffset: 0,
					target: GLTF_ARRAY_BUFFER
				},
				{
					// Normals ARRAY_BUFFER
					buffer: 0,
					byteLength: 0,
					byteOffset: 0,
					target: GLTF_ARRAY_BUFFER
				}
			],
			accessors: [
				{
					// Vertices (Float)
					name: 'POSITION',
					bufferView: 0,
					byteOffset: 0,
					componentType: GLTF_FLOAT,
					count: 0,
					type: 'VEC3'
				},
				{
					// Normals (Float)
					name: 'NORMAL',
					bufferView: 1,
					byteOffset: 0,
					componentType: GLTF_FLOAT,
					count: 0,
					type: 'VEC3'
				},
			],
			meshes: [],
			scene: 0,
			extras: this.skins || this.surface_tracks.length > 0 ? { wow_export: { ...this.skins, tracks: this.surface_tracks } } : undefined
		};

		const primitive_attributes = {
			POSITION: 0,
			NORMAL: 1
		};

		const add_scene_node = (node) => {
			root.nodes.push(node);
			root.nodes[0].children.push(root.nodes.length - 1);
			return node;
		};

		const add_buffered_accessor = (accessor, buffer_target, add_primitive = false) => {
			const buffer_idx = root.bufferViews.push({
				buffer: 0,
				byteLength: 0,
				byteOffset: 0,
				target: buffer_target
			}) - 1;

			if (add_primitive)
				primitive_attributes[accessor.name] = buffer_idx;

			return root.accessors.push(Object.assign(accessor, {
				bufferView: buffer_idx
			})) - 1;
		};

		const nodes = root.nodes;
		const bones = this.bones;
		const bone_lookup_map = new Map();

		let idx_inv_bind = -1;
		let idx_bone_joints = -1
		let idx_bone_weights = -1;
		const animationBufferMap = new Map();
		const loop_data = [];

		if (bones.length > 0) {
			idx_bone_joints = add_buffered_accessor({
				// Bone joints/indices (Byte)
				name: 'JOINTS_0',
				byteOffset: 0,
				componentType: GLTF_UNSIGNED_BYTE,
				count: 0,
				type: 'VEC4'
			}, GLTF_ARRAY_BUFFER, true);

			idx_bone_weights = add_buffered_accessor({
				// Bone weights (Byte)
				name: 'WEIGHTS_0',
				byteOffset: 0,
				componentType: GLTF_UNSIGNED_BYTE,
				count: 0,
				normalized: true,
				type: 'VEC4'
			}, GLTF_ARRAY_BUFFER, true);

			idx_inv_bind = add_buffered_accessor({
				// Inverse matrices (Float)
				name: 'INV_BIND_MATRICES',
				byteOffset: 0,
				componentType: GLTF_FLOAT,
				count: 0,
				type: 'MAT4'
			}, undefined);

			const skin = {
				name: this.name + "_Armature",
				joints: [],
				inverseBindMatrices: idx_inv_bind,
				skeleton: 0
			};

			root.skins = [skin];

			const skeleton = add_scene_node({
				name: this.name + '_skeleton',
				children: []
			});

			const animation_buffer_lookup_map = new Map();

			// Animations without any keyframes (such as aliases) do not move any bones. Tracks which loop
			// on their own are part of all others, including those where nothing else moves.
			const has_loops = bones.some(bone => BONE_CHANNELS.some(({ track }) => is_looping(bone[track])));
			const has_keyframes = this.animations.map(({ flags }, i) =>
				(has_loops && (flags & 0x20) !== 0 && (flags & 0x40) === 0) ||
				bones.some(bone => BONE_CHANNELS.some(({ track }) => !is_looping(bone[track]) && bone[track].timestamps[i]?.length > 0))
			);

			if (core.config.modelsExportAnimations) {
				for (var animationIndex = 0; animationIndex < this.animations.length; animationIndex++) {
					var requiredBufferSize = 0;
					if (has_keyframes[animationIndex]) {
						// A float for the timestamp of each keyframe, followed by its value.
						for (const bone of bones) {
							for (const { track, stride } of BONE_CHANNELS) {
								if (bone[track].interpolation <= MAX_INTERPOLATION)
									requiredBufferSize += this._get_keyframes(bone, track, animationIndex).timestamps.length * (1 + stride) * 4;
							}
						}
					}

					if (requiredBufferSize > 0) {
						animationBufferMap.set(this.animations[animationIndex].id + "-" + this.animations[animationIndex].variationIndex, BufferWrapper.alloc(requiredBufferSize, true));

						if (format === 'glb') {
							// glb mode: animations go into buffer 0 (main binary chunk)
							animation_buffer_lookup_map.set(this.animations[animationIndex].id + "-" + this.animations[animationIndex].variationIndex, 0);
						} else {
							// gltf mode: animations get separate buffer files
							root.buffers.push({
								uri: path.basename(outBIN, ".bin") + "_anim" + this.animations[animationIndex].id + "-" + this.animations[animationIndex].variationIndex + ".bin",
								byteLength: requiredBufferSize
							});
							animation_buffer_lookup_map.set(this.animations[animationIndex].id + "-" + this.animations[animationIndex].variationIndex, root.buffers.length - 1);
						}
					}
				}

				// Animations
				root.animations = [];

				for (const [index, animation] of this.animations.entries()) {
					root.animations.push(
						{
							"samplers" : [],
							"channels" : [],
							"name" : AnimMapper.get_anim_name(animation.id) + " (ID " + animation.id + " variation " + animation.variationIndex + ")",
							"extras": get_animation_extras(animation, this.animation_events[index], bones.length)
						}
					);
				}
			}
			
			const posed_bones = core.config.modelsExportAnimations ? new Set() : this._get_posed_bones();
			const stand_index = Math.max(this.animations.findIndex(e => e.id === 0 && e.variationIndex === 0), 0);

			// Add bone nodes.
			const loops = [];
			for (let bi = 0; bi < bones.length; bi++) {
				const nodeIndex = nodes.length;
				const bone = bones[bi];
	
				let parent_pos = [0, 0, 0];
				if (bone.parentBone > -1) {
					const parent_bone = bones[bone.parentBone];
					parent_pos = parent_bone.pivot;
	
					const parent_node = bone_lookup_map.get(bone.parentBone);
					parent_node.children ? parent_node.children.push(nodeIndex) : parent_node.children = [nodeIndex];
				} else {
					// Parent stray bones to the skeleton root.
					skeleton.children.push(nodeIndex);
				}

				const bone_name = BoneMapper.get_bone_name(bone.boneID, bi, bone.boneNameCRC);

				const prefix_node = {
					name: bone_name + '_p',
					translation: bone.pivot.map((v, i) => v - parent_pos[i]),
					children: [nodeIndex + 1]
				};

				// Define how node acts, if we don't use prefixes we need to add position translation
				const node = core.config.modelsExportWithBonePrefix ?
				{ name: bone_name } :
				{ name: bone_name, translation: bone.pivot.map((v, i) => v - parent_pos[i])};
				
				bone_lookup_map.set(bi, node);

				const billboard = get_billboard(bone.flags);
				if (billboard !== undefined)
					node.extras = { wow_export: { billboard } };

				// Without a prefix node, the bone itself carries the pivot offset. Animated
				// translations replace that of the node, so they need to include it.
				const joint_index = core.config.modelsExportWithBonePrefix ? nodeIndex + 1 : nodeIndex;
				const rest_translation = node.translation ?? [0, 0, 0];

				if (posed_bones.has(bi)) {
					const translation = this._get_keyframes(bone, 'translation', stand_index).values[0];
					if (translation)
						node.translation = rest_translation.map((v, i) => v + translation[i]);

					const rotation = this._get_keyframes(bone, 'rotation', stand_index).values[0];
					if (rotation) {
						const length = Math.hypot(...rotation);
						node.rotation = Array.from(rotation, v => v / length);
					}

					const scale = this._get_keyframes(bone, 'scale', stand_index).values[0];
					if (scale)
						node.scale = Array.from(scale);
				}

				if (core.config.modelsExportWithBonePrefix){
					nodes.push(prefix_node);
					nodes.push(node);
				}
				else{
					nodes.push(node);
				}

				this.inverseBindMatrices.push(...vec3_to_mat4x4(bone.pivot));

				// We need to wrap this in ifelse or we will create race condition due to the node push above (what)
				if (core.config.modelsExportWithBonePrefix){
					skin.joints.push(nodeIndex + 1);
				}
				else{
					//Don't do +1 if we remove the prefix nodes
					//https://github.com/Kruithne/wow.export/commit/7a19dcb60ff20b5ca1e2b2f83b6c10ae0afcf5a2#diff-e1681bb244fd61a8a3840e513733c6d99e50b715768f2971a87200d2abd86152L291-L304
					skin.joints.push(nodeIndex);
				}

				
				// Skip rest of the bone logic if we're not exporting animations.
				if (!core.config.modelsExportAnimations)
					continue;

				for (const { track, name, type, stride } of BONE_CHANNELS) {
					// NONE (0) is STEP in glTF and LINEAR (1) is the same. The rest (2 - bezier spline, 3 - hermite spline) will require... well, math.
					if (bone[track].interpolation > MAX_INTERPOLATION) {
						log.write("Bone " + bi + " has unsupported interpolation type for " + track + ", skipping.");
						continue;
					}

					const interpolation = bone[track].interpolation === 0 ? 'STEP' : 'LINEAR';
					const to_output = track === 'translation' ? value => value.map((v, axis) => v + rest_translation[axis]) : value => value;

					if (is_looping(bone[track]))
						loops.push({ node: joint_index, path: track, type, stride, interpolation, to_output, track: bone[track] });

					for (let i = 0; i < this.animations.length; i++) {
						if (!has_keyframes[i])
							continue;

						const { timestamps, values } = this._get_keyframes(bone, track, i);
						if (timestamps.length === 0)
							continue;

						const animName = this.animations[i].id + "-" + this.animations[i].variationIndex;
						const animationBuffer = animationBufferMap.get(animName);
						const buffer = animation_buffer_lookup_map.get(animName);

						// pair timestamps with values and sort to maintain gltf 2.0 spec compliance
						const paired = timestamps.map((time, j) => ({ time: time / 1000, value: to_output(values[j]) }));
						paired.sort((a, b) => a.time - b.time);

						// note: byteOffset stored here is relative to animation buffer, will be updated later for glb
						root.bufferViews.push({
							buffer,
							byteLength: paired.length * 4,
							byteOffset: animationBuffer.offset,
							name: name + '_TIMESTAMPS_' + bi + '_' + i,
						});

						for (const entry of paired)
							animationBuffer.writeFloatLE(entry.time);

						const input = root.accessors.push({
							name: name + '_TIMESTAMPS_' + bi + '_' + i,
							bufferView: root.bufferViews.length - 1,
							byteOffset: 0,
							type: 'SCALAR',
							componentType: GLTF_FLOAT,
							min: [0],
							max: [this.animations[i].duration / 1000],
							count: paired.length
						}) - 1;

						root.bufferViews.push({
							buffer,
							byteLength: paired.length * stride * 4,
							byteOffset: animationBuffer.offset,
							name: name + '_VALUES_' + bi + '_' + i,
						});

						const min = Array(stride).fill(Infinity);
						const max = Array(stride).fill(-Infinity);
						for (const { value } of paired) {
							for (let axis = 0; axis < stride; axis++) {
								animationBuffer.writeFloatLE(value[axis]);
								min[axis] = Math.min(min[axis], value[axis]);
								max[axis] = Math.max(max[axis], value[axis]);
							}
						}

						const output = root.accessors.push({
							name: name + '_VALUES_' + bi + '_' + i,
							bufferView: root.bufferViews.length - 1,
							byteOffset: 0,
							type,
							componentType: GLTF_FLOAT,
							min,
							max,
							count: paired.length
						}) - 1;

						const { samplers, channels } = root.animations[i];
						samplers.push({ input, interpolation, output });
						channels.push({ sampler: samplers.length - 1, target: { node: joint_index, path: track } });
					}
				}
			}

			const keep_empty_animations = core.config.expertMode && core.config.modelsExportEmptyAnimations;
			if (root.animations && !keep_empty_animations)
				remove_empty_animations(root);

			// The original keyframes of the loops, as their duration differs from that of animations.
			if (loops.length > 0) {
				skin.extras = { wow_export: { loops: loops.map(({ node, path, type, stride, interpolation, to_output, track }) => {
					const add_values = (values, type, stride) => {
						const accessor = add_buffered_accessor({ byteOffset: 0, componentType: GLTF_FLOAT, count: 0, type }, undefined);
						loop_data.push({ accessor, values, stride });
						return accessor;
					};

					const { timestamps, values } = get_loop_keyframes(track);
					return {
						node,
						path,
						interpolation,
						input: add_values(timestamps.map(time => time / 1000), 'SCALAR', 1),
						output: add_values(values.flatMap(value => Array.from(to_output(value))), type, stride)
					};
				}) } };
			}

			const add_point = (name, bone, position, extras) => {
				const bone_node = bone_lookup_map.get(bone);
				if (bone_node === undefined)
					return;

				bone_node.children ??= [];
				bone_node.children.push(nodes.length);
				nodes.push({ name, translation: position.map((v, i) => v - bones[bone].pivot[i]), extras: { wow_export: extras } });
			};

			for (const { id, bone, position } of this.attachments)
				add_point(AttachmentMapper.get_attachment_name(id), bone, position, { attachment: id });

			for (const [index, { bone, position, info }] of this.emitters.entries())
				add_point('Particles_' + index, bone, position, { particles: info });
		}

		if (this.cameras.length > 0) {
			root.cameras = this.cameras.map(({ name, near, far, fov, aspect }) => ({
				name,
				type: 'perspective',
				perspective: { aspectRatio: aspect, yfov: fov, znear: near, zfar: far }
			}));

			for (const [camera, { type, name, position, target }] of this.cameras.entries())
				add_scene_node({ name: this.name + '_' + name, camera, translation: position, rotation: look_at(position, target), extras: { wow_export: { camera: type } } });
		}

		if (this.textures.size > 0) {
			root.images = [];
			root.textures = [];
			root.materials = [];
		}

		const materialMap = new Map();
		const texture_buffer_views = [];

		for (const [fileDataID, texFile] of this.textures) {
			const imageIndex = root.images.length;
			const textureIndex = root.textures.length;
			const materialIndex = root.materials.length;

			if (format === 'glb' && this.texture_buffers.has(fileDataID)) {
				// glb mode with embedded textures: use bufferView reference
				const buffer = this.texture_buffers.get(fileDataID);
				texture_buffer_views.push({ fileDataID, buffer });
				root.images.push({
					bufferView: -1,
					mimeType: buffer.raw.toString('latin1', 0, 4) === 'DDS ' ? 'image/vnd-ms.dds' : 'image/png'
				});
			} else {
				// gltf mode or no buffer: use uri reference
				let mat_path = texFile.matPathRelative;
				if (use_absolute)
					mat_path = path.resolve(out_dir, mat_path);

				root.images.push({ uri: mat_path });
			}

			root.textures.push({ source: imageIndex });
			root.materials.push({
				name: path.basename(texFile.matName, path.extname(texFile.matName)),
				emissiveFactor: [0, 0, 0],
				pbrMetallicRoughness: {
					baseColorTexture: {
						index: textureIndex
					},
					metallicFactor: 0
				}
			});

			materialMap.set(texFile.matName, materialIndex);
		}

		// Meshes can use the same texture in different ways, each of which needs its own material.
		const surface_materials = new Map();
		const get_material = (mesh) => {
			const base_index = materialMap.get(mesh.matName);
			if (base_index === undefined)
				return root.materials ? 0 : undefined;

			if (!surface_materials.has(base_index))
				surface_materials.set(base_index, new Map());

			const surface = mesh.surface ?? {};
			const key = JSON.stringify(surface);
			const existing = surface_materials.get(base_index);

			if (!existing.has(key)) {
				const { name, emissiveFactor, pbrMetallicRoughness } = root.materials[base_index];
				if (existing.size === 0) {
					Object.assign(root.materials[base_index], surface);
					existing.set(key, base_index);
				} else {
					const suffix = (surface.alphaMode ?? 'OPAQUE').toLowerCase() + (surface.doubleSided ? '_twosided' : '');
					existing.set(key, root.materials.length);
					root.materials.push({ name: name + '_' + suffix, emissiveFactor, pbrMetallicRoughness, ...surface });
				}
			}

			return existing.get(key);
		};

		const mesh_component_meta = Array(this.meshes.length);
		for (let i = 0, n = this.meshes.length; i < n; i++) {
			const mesh = this.meshes[i];

			let component_type = GLTF_UNSIGNED_BYTE;
			let component_sizeof = 1;
			for (const idx of mesh.triangles) {
				if (idx > 255 && component_type === GLTF_UNSIGNED_BYTE) {
					component_type = GLTF_UNSIGNED_SHORT;
					component_sizeof = 2;
				} else if (idx > 65535 && component_type === GLTF_UNSIGNED_SHORT) {
					component_type = GLTF_UNSIGNED_INT;
					component_sizeof = 4;
					break;
				}
			}

			const byte_length = mesh.triangles.length * component_sizeof;

			mesh_component_meta[i] = {
				byte_length,
				component_type
			};
		}

		const bins = [];

		const component_sizes = {
			[GLTF_UNSIGNED_BYTE]: 1,
			[GLTF_UNSIGNED_SHORT]: 2,
			[GLTF_UNSIGNED_INT]: 4,
			[GLTF_FLOAT]: 4
		};

		let bin_ofs = 0;
		const writeData = (index, arr, stride, componentType) => {
			const view = root.bufferViews[index];
			const accessor = root.accessors[index];

			const component_size = component_sizes[componentType];
			const misalignment = bin_ofs % component_size;
			const padding = misalignment > 0 ? component_size - misalignment : 0;

			bin_ofs += padding;
			view.byteOffset = bin_ofs;

			const buffer_length = arr.length * component_size;
			view.byteLength = buffer_length;

			bin_ofs += buffer_length;

			const buffer = BufferWrapper.alloc(buffer_length + padding, true);

			if (padding > 0)
				buffer.fill(0, padding);

			accessor.count = arr.length / stride;

			calculate_min_max(arr, stride, accessor);
			for (const node of arr) {
				if (componentType === GLTF_FLOAT)
					buffer.writeFloatLE(node);
				else if (componentType === GLTF_UNSIGNED_BYTE)
					buffer.writeUInt8(node);
			}

			bins.push(buffer);
		};

		writeData(0, this.vertices, 3, GLTF_FLOAT);
		writeData(1, this.normals, 3, GLTF_FLOAT);

		if (bones.length > 0) {
			writeData(idx_bone_joints, this.boneIndices, 4, GLTF_UNSIGNED_BYTE);
			writeData(idx_bone_weights, this.boneWeights, 4, GLTF_UNSIGNED_BYTE);
			writeData(idx_inv_bind, this.inverseBindMatrices, 16, GLTF_FLOAT);

			for (const { accessor, values, stride } of loop_data)
				writeData(accessor, values, stride, GLTF_FLOAT);
		}

		for (let i = 0, n = this.uvs.length; i < n; i++)  {
			const uv = this.uvs[i];
			const index = root.bufferViews.length;

			const accessor_name = 'TEXCOORD_' + i;
			primitive_attributes[accessor_name] = index;

			root.accessors.push({
				name: accessor_name,
				bufferView: root.bufferViews.length,
				byteOffset: 0,
				componentType: GLTF_FLOAT,
				count: uv.length / 2,
				type: 'VEC2'
			});

			root.bufferViews.push({
				buffer: 0,
				byteLength: 0,
				byteOffset: 0,
				target: GLTF_ARRAY_BUFFER
			});

			writeData(index, uv, 2, GLTF_FLOAT);
		}

		for (const [name, values, type, stride] of [['_WOW_GLOW', this.glow_strength, 'SCALAR', 1], ['_WOW_LIGHT', this.baked_light, 'VEC3', 3]]) {
			if (!values)
				continue;

			const index = root.bufferViews.length;
			primitive_attributes[name] = root.accessors.length;
			root.accessors.push({ name, bufferView: index, byteOffset: 0, componentType: GLTF_FLOAT, count: 0, type });
			root.bufferViews.push({ buffer: 0, byteLength: 0, byteOffset: 0, target: GLTF_ARRAY_BUFFER });
			writeData(index, values, stride, GLTF_FLOAT);
		}

		for (let i = 0, n = this.meshes.length; i < n; i++) {
			const mesh = this.meshes[i];
			const mesh_meta = mesh_component_meta[i];

			const component_type = mesh_meta.component_type;

			const bufferViewIndex = root.bufferViews.length;
			const accessorIndex = root.accessors.length;

			const component_size = component_sizes[component_type];
			const misalignment = bin_ofs % component_size;
			const padding = misalignment > 0 ? component_size - misalignment : 0;

			bin_ofs += padding;

			// Create ELEMENT_ARRAY_BUFFER for mesh indices.
			root.bufferViews.push({
				buffer: 0,
				byteLength: mesh_meta.byte_length,
				byteOffset: bin_ofs,
				target: GLTF_ELEMENT_ARRAY_BUFFER
			});

			bin_ofs += mesh_meta.byte_length;

			const buffer = BufferWrapper.alloc(mesh_meta.byte_length + padding, true);

			if (padding > 0)
				buffer.fill(0, padding);

			// Create accessor for the mesh indices.
			root.accessors.push({
				bufferView: bufferViewIndex,
				byteOffset: 0,
				componentType: component_type,
				count: mesh.triangles.length,
				type: 'SCALAR'
			});

			// Write indices into the binary.
			if (component_type === GLTF_UNSIGNED_BYTE) {
				for (const idx of mesh.triangles)
					buffer.writeUInt8(idx);
			} else if (component_type === GLTF_UNSIGNED_SHORT) {
				for (const idx of mesh.triangles)
					buffer.writeUInt16LE(idx);
			} else if (component_type === GLTF_UNSIGNED_INT) {
				for (const idx of mesh.triangles)
					buffer.writeUInt32LE(idx);
			}

			const meshIndex = root.meshes.length;
			root.meshes.push({
				primitives: [
					{
						attributes: primitive_attributes,
						indices: accessorIndex,
						mode: GLTF_TRIANGLES,
						material: get_material(mesh)
					}
				],
				extras: get_mesh_extras(mesh)
			});

			const node = { name: `${this.name}_${mesh.name}`, mesh: meshIndex };
			if (bones.length > 0)
				node.skin = 0;

			add_scene_node(node);
			bins.push(buffer);
		}

		// export equipment models
		for (let eqIdx = 0; eqIdx < this.equipment_models.length; eqIdx++) {
			const equip = this.equipment_models[eqIdx];

			// create accessors for equipment geometry
			const eq_vert_accessor = root.accessors.length;
			const eq_vert_bufview = root.bufferViews.length;
			root.bufferViews.push({
				buffer: 0,
				byteLength: 0,
				byteOffset: 0,
				target: GLTF_ARRAY_BUFFER
			});
			root.accessors.push({
				name: 'EQ_POSITION_' + eqIdx,
				bufferView: eq_vert_bufview,
				byteOffset: 0,
				componentType: GLTF_FLOAT,
				count: 0,
				type: 'VEC3'
			});

			const eq_norm_accessor = root.accessors.length;
			const eq_norm_bufview = root.bufferViews.length;
			root.bufferViews.push({
				buffer: 0,
				byteLength: 0,
				byteOffset: 0,
				target: GLTF_ARRAY_BUFFER
			});
			root.accessors.push({
				name: 'EQ_NORMAL_' + eqIdx,
				bufferView: eq_norm_bufview,
				byteOffset: 0,
				componentType: GLTF_FLOAT,
				count: 0,
				type: 'VEC3'
			});

			// equipment primitive attributes
			const eq_prim_attribs = {
				POSITION: eq_vert_accessor,
				NORMAL: eq_norm_accessor
			};

			// write equipment vertices
			{
				const component_size = 4;
				const misalignment = bin_ofs % component_size;
				const padding = misalignment > 0 ? component_size - misalignment : 0;
				bin_ofs += padding;

				root.bufferViews[eq_vert_bufview].byteOffset = bin_ofs;
				const buffer_length = equip.vertices.length * component_size;
				root.bufferViews[eq_vert_bufview].byteLength = buffer_length;
				bin_ofs += buffer_length;

				root.accessors[eq_vert_accessor].count = equip.vertices.length / 3;
				calculate_min_max(equip.vertices, 3, root.accessors[eq_vert_accessor]);

				const buffer = BufferWrapper.alloc(buffer_length + padding, true);
				if (padding > 0)
					buffer.fill(0, padding);

				for (const v of equip.vertices)
					buffer.writeFloatLE(v);

				bins.push(buffer);
			}

			// write equipment normals
			{
				const component_size = 4;
				const misalignment = bin_ofs % component_size;
				const padding = misalignment > 0 ? component_size - misalignment : 0;
				bin_ofs += padding;

				root.bufferViews[eq_norm_bufview].byteOffset = bin_ofs;
				const buffer_length = equip.normals.length * component_size;
				root.bufferViews[eq_norm_bufview].byteLength = buffer_length;
				bin_ofs += buffer_length;

				root.accessors[eq_norm_accessor].count = equip.normals.length / 3;
				calculate_min_max(equip.normals, 3, root.accessors[eq_norm_accessor]);

				const buffer = BufferWrapper.alloc(buffer_length + padding, true);
				if (padding > 0)
					buffer.fill(0, padding);

				for (const n of equip.normals)
					buffer.writeFloatLE(n);

				bins.push(buffer);
			}

			// write equipment UVs
			if (equip.uv && equip.uv.length > 0) {
				const eq_uv_accessor = root.accessors.length;
				const eq_uv_bufview = root.bufferViews.length;
				eq_prim_attribs['TEXCOORD_0'] = eq_uv_accessor;

				root.bufferViews.push({
					buffer: 0,
					byteLength: 0,
					byteOffset: 0,
					target: GLTF_ARRAY_BUFFER
				});
				root.accessors.push({
					name: 'EQ_TEXCOORD_0_' + eqIdx,
					bufferView: eq_uv_bufview,
					byteOffset: 0,
					componentType: GLTF_FLOAT,
					count: equip.uv.length / 2,
					type: 'VEC2'
				});

				const component_size = 4;
				const misalignment = bin_ofs % component_size;
				const padding = misalignment > 0 ? component_size - misalignment : 0;
				bin_ofs += padding;

				root.bufferViews[eq_uv_bufview].byteOffset = bin_ofs;
				const buffer_length = equip.uv.length * component_size;
				root.bufferViews[eq_uv_bufview].byteLength = buffer_length;
				bin_ofs += buffer_length;

				const buffer = BufferWrapper.alloc(buffer_length + padding, true);
				if (padding > 0)
					buffer.fill(0, padding);

				for (const uv of equip.uv)
					buffer.writeFloatLE(uv);

				bins.push(buffer);
			}

			// write equipment bone indices (for skinned equipment)
			let eq_has_skin = false;
			if (equip.boneIndices && equip.boneIndices.length > 0 && bones.length > 0) {
				eq_has_skin = true;

				const eq_joints_accessor = root.accessors.length;
				const eq_joints_bufview = root.bufferViews.length;
				eq_prim_attribs['JOINTS_0'] = eq_joints_accessor;

				root.bufferViews.push({
					buffer: 0,
					byteLength: 0,
					byteOffset: 0,
					target: GLTF_ARRAY_BUFFER
				});
				root.accessors.push({
					name: 'EQ_JOINTS_0_' + eqIdx,
					bufferView: eq_joints_bufview,
					byteOffset: 0,
					componentType: GLTF_UNSIGNED_BYTE,
					count: equip.boneIndices.length / 4,
					type: 'VEC4'
				});

				const misalignment = bin_ofs % 1;
				const padding = 0;
				bin_ofs += padding;

				root.bufferViews[eq_joints_bufview].byteOffset = bin_ofs;
				const buffer_length = equip.boneIndices.length;
				root.bufferViews[eq_joints_bufview].byteLength = buffer_length;
				bin_ofs += buffer_length;

				const buffer = BufferWrapper.alloc(buffer_length, true);
				for (const idx of equip.boneIndices)
					buffer.writeUInt8(idx);

				bins.push(buffer);

				// write equipment bone weights
				const eq_weights_accessor = root.accessors.length;
				const eq_weights_bufview = root.bufferViews.length;
				eq_prim_attribs['WEIGHTS_0'] = eq_weights_accessor;

				root.bufferViews.push({
					buffer: 0,
					byteLength: 0,
					byteOffset: 0,
					target: GLTF_ARRAY_BUFFER
				});
				root.accessors.push({
					name: 'EQ_WEIGHTS_0_' + eqIdx,
					bufferView: eq_weights_bufview,
					byteOffset: 0,
					componentType: GLTF_UNSIGNED_BYTE,
					normalized: true,
					count: equip.boneWeights.length / 4,
					type: 'VEC4'
				});

				root.bufferViews[eq_weights_bufview].byteOffset = bin_ofs;
				const weights_buffer_length = equip.boneWeights.length;
				root.bufferViews[eq_weights_bufview].byteLength = weights_buffer_length;
				bin_ofs += weights_buffer_length;

				const weights_buffer = BufferWrapper.alloc(weights_buffer_length, true);
				for (const w of equip.boneWeights)
					weights_buffer.writeUInt8(w);

				bins.push(weights_buffer);
			}

			// write equipment meshes
			for (let mI = 0; mI < equip.meshes.length; mI++) {
				const mesh = equip.meshes[mI];

				// determine component type for indices
				let component_type = GLTF_UNSIGNED_BYTE;
				let component_sizeof = 1;
				for (const idx of mesh.triangles) {
					if (idx > 255 && component_type === GLTF_UNSIGNED_BYTE) {
						component_type = GLTF_UNSIGNED_SHORT;
						component_sizeof = 2;
					} else if (idx > 65535 && component_type === GLTF_UNSIGNED_SHORT) {
						component_type = GLTF_UNSIGNED_INT;
						component_sizeof = 4;
						break;
					}
				}

				const byte_length = mesh.triangles.length * component_sizeof;
				const bufferViewIndex = root.bufferViews.length;
				const accessorIndex = root.accessors.length;

				const component_size = component_sizeof;
				const misalignment = bin_ofs % component_size;
				const padding = misalignment > 0 ? component_size - misalignment : 0;
				bin_ofs += padding;

				root.bufferViews.push({
					buffer: 0,
					byteLength: byte_length,
					byteOffset: bin_ofs,
					target: GLTF_ELEMENT_ARRAY_BUFFER
				});

				bin_ofs += byte_length;

				const buffer = BufferWrapper.alloc(byte_length + padding, true);
				if (padding > 0)
					buffer.fill(0, padding);

				root.accessors.push({
					bufferView: bufferViewIndex,
					byteOffset: 0,
					componentType: component_type,
					count: mesh.triangles.length,
					type: 'SCALAR'
				});

				if (component_type === GLTF_UNSIGNED_BYTE) {
					for (const idx of mesh.triangles)
						buffer.writeUInt8(idx);
				} else if (component_type === GLTF_UNSIGNED_SHORT) {
					for (const idx of mesh.triangles)
						buffer.writeUInt16LE(idx);
				} else if (component_type === GLTF_UNSIGNED_INT) {
					for (const idx of mesh.triangles)
						buffer.writeUInt32LE(idx);
				}

				const meshIndex = root.meshes.length;
				root.meshes.push({
					primitives: [{
						attributes: eq_prim_attribs,
						indices: accessorIndex,
						mode: GLTF_TRIANGLES,
						material: get_material(mesh)
					}],
					extras: get_mesh_extras(mesh)
				});

				const node = { name: `${equip.name}_${mesh.name}`, mesh: meshIndex };

				// apply skin or parent to attachment bone
				if (eq_has_skin)
					node.skin = 0;

				const attachment_node = eq_has_skin ? undefined : bone_lookup_map.get(equip.attachment?.bone);
				if (attachment_node !== undefined) {
					const pivot = bones[equip.attachment.bone].pivot;
					node.translation = equip.attachment.position.map((v, i) => v - pivot[i]);

					attachment_node.children ??= [];
					attachment_node.children.push(nodes.length);
					nodes.push(node);
				} else {
					add_scene_node(node);
				}

				bins.push(buffer);
			}
		}

		// pack texture buffers into binary for glb mode
		if (format === 'glb' && texture_buffer_views.length > 0) {
			for (let i = 0; i < texture_buffer_views.length; i++) {
				const tex_view = texture_buffer_views[i];
				const tex_buffer = tex_view.buffer;

				// create bufferView for this texture
				const buffer_view_index = root.bufferViews.length;
				root.bufferViews.push({
					buffer: 0,
					byteLength: tex_buffer.byteLength,
					byteOffset: bin_ofs
				});

				// update the image's bufferView reference
				root.images[i].bufferView = buffer_view_index;

				bin_ofs += tex_buffer.byteLength;
				bins.push(tex_buffer);
			}
		}

		// pack animation buffers into binary for glb mode
		if (format === 'glb' && animationBufferMap.size > 0) {
			const anim_buffer_base_offsets = new Map();

			// store base offset for each animation buffer
			for (const [animName, animBuffer] of animationBufferMap) {
				anim_buffer_base_offsets.set(animName, bin_ofs);
				bin_ofs += animBuffer.byteLength;
				bins.push(animBuffer);
			}

			// update all bufferViews that reference animation data
			for (const bufferView of root.bufferViews) {
				if (bufferView.buffer === 0 && bufferView.name && (
					bufferView.name.startsWith('TRANS_') ||
					bufferView.name.startsWith('ROT_') ||
					bufferView.name.startsWith('SCALE_')
				)) {
					// extract animation name from bufferView name
					const name_parts = bufferView.name.split('_');
					const bone_idx = name_parts[2];
					const anim_idx = name_parts[3];
					const animName = this.animations[anim_idx].id + "-" + this.animations[anim_idx].variationIndex;

					// update byteOffset to absolute position in combined buffer
					const base_offset = anim_buffer_base_offsets.get(animName);
					bufferView.byteOffset += base_offset;
				}
			}
		}

		const bin_combined = BufferWrapper.concat(bins);
		root.buffers[0].byteLength = bin_combined.byteLength;

		await generics.createDirectory(path.dirname(this.out));

		if (format === 'glb') {
			// glb mode: package json and bin into glb container
			const GLBWriter = require('./GLBWriter');
			const glb_writer = new GLBWriter(JSON.stringify(root), bin_combined);
			const glb_buffer = glb_writer.pack();
			await glb_buffer.writeToFile(outGLTF);
		} else {
			// gltf mode: write separate json and bin files
			root.buffers[0].uri = path.basename(outBIN);
			await fsp.writeFile(outGLTF, JSON.stringify(root, null, '\t'), 'utf8');
			recorder.add_file(outGLTF);
			await bin_combined.writeToFile(outBIN);
		}

		// write out animation buffers (gltf mode only, glb embeds them)
		if (format === 'gltf') {
			for (const [animationName, animationBuffer] of animationBufferMap) {
				const animationPath = path.join(out_dir, path.basename(outBIN, ".bin") + "_anim" + animationName + ".bin");
				await animationBuffer.writeToFile(animationPath);
			}
		}
	}
}

module.exports = GLTFWriter;