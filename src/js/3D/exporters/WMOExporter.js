/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>, Marlamin <marlamin@marlamin.com>
	License: MIT

	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet and Wobblucy
 */
const core = require('../../core');
const recorder = require('../../export-recorder');
const log = require('../../log');
const listfile = require('../../casc/listfile');
const path = require('path');
const generics = require('../../generics');
const staging = require('../../staging');

const WMOLoader = require('../loaders/WMOLoader');
const OBJWriter = require('../writers/OBJWriter');
const MTLWriter = require('../writers/MTLWriter');
const STLWriter = require('../writers/STLWriter');
const CSVWriter = require('../writers/CSVWriter');
const GLTFWriter = require('../writers/GLTFWriter');
const JSONWriter = require('../writers/JSONWriter');
const { ExportSpace } = require('../ExportSpace');
const { get_chosen_doodads } = require('../DoodadSets');
const ExportHelper = require('../../casc/export-helper');
const SimpleMaterials = require('../SimpleMaterials');
const M2Exporter = require('./M2Exporter');
const M3Exporter = require('./M3Exporter');
const { get_texture, prepare_texture, write_texture } = require('./write-texture');
const constants = require('../../constants');
const WMOShaderMapper = require('../WMOShaderMapper');
const { get_wmo_liquid_type, get_liquid_category } = require('../../wow/LiquidTypes');
const { get_blend_colors, get_baked_light } = require('../WMOVertexColors');

const doodadCache = new Set();

// Same as in wmo_material.inc.glsl.
const WMO_ALPHA_CUTOFF = 0.904;

// Pixel shaders which are opaque regardless of the blend mode, also in wmo_material.inc.glsl.
const WMO_OPAQUE_SHADERS = new Set([
	WMOShaderMapper.WMOPixelShader.MapObjEnv,
	WMOShaderMapper.WMOPixelShader.MapObjOpaque,
	WMOShaderMapper.WMOPixelShader.MapObjEnvMetal,
	WMOShaderMapper.WMOPixelShader.MapObjTwoLayerDiffuseOpaque,
	WMOShaderMapper.WMOPixelShader.MapObjAdditiveMaskedEnvMetal
]);

const GROUP_FLAG_UNREACHABLE = 0x80;

const TRIANGLE_FLAG_DETAIL = 0x4;
const TRIANGLE_FLAG_COLLISION = 0x8;
const TRIANGLE_FLAG_RENDER = 0x20;

/**
 * Check if a triangle has collision. Everything visible does unless it is marked as detail, as
 * well as some triangles which are not visible.
 * @param {{ flags: number }} info
 * @returns {boolean}
 */
const is_collidable = ({ flags }) => (flags & TRIANGLE_FLAG_COLLISION) !== 0 ||
	(flags & (TRIANGLE_FLAG_RENDER | TRIANGLE_FLAG_DETAIL)) === TRIANGLE_FLAG_RENDER;

/**
 * Get the glTF material properties for a WMO material.
 * @param {object} material
 * @returns {object|undefined}
 */
const get_gltf_surface = (material) => {
	if (!material)
		return undefined;

	const is_opaque = WMO_OPAQUE_SHADERS.has(WMOShaderMapper.WMOShaderMap[material.shader]?.PixelShader);
	return GLTFWriter.get_surface(is_opaque ? 0 : material.blendMode, (material.flags & 0x4) !== 0, WMO_ALPHA_CUTOFF);
};

// Pixel shaders with a glow on the second UV layer. Its strength is part of the vertex colors.
const WMO_GLOW_SHADERS = new Set([
	WMOShaderMapper.WMOPixelShader.MapObjDiffuseEmissive,
	WMOShaderMapper.WMOPixelShader.MapObjEnvMetalEmissive,
	WMOShaderMapper.WMOPixelShader.MapObjTwoLayerDiffuseEmissive
]);

// Pixel shader of surfaces which are painted with up to four materials. Each has its own UV layer, and
// colors2 has how much there is of them at each vertex.
const WMO_LAYERED_SHADER = WMOShaderMapper.WMOPixelShader.MapObjDFShader;

const get_pixel_shader = material => WMOShaderMapper.WMOShaderMap[material?.shader]?.PixelShader;
const get_batch_material = batch => ((batch.flags & 2) === 2) ? batch.possibleBox2[2] : batch.materialID;
const get_layer_textures = material => [material.texture2, material.texture3, material.color3, material.flags3];

/**
 * Check if any surface of a WMO group has a certain shader.
 * @param {WMOLoader} wmo
 * @param {WMOLoader} group
 * @param {function(number): boolean} is_match - Gets the pixel shader.
 * @returns {boolean}
 */
const has_shader = (wmo, group, is_match) => {
	return group.renderBatches?.some(batch => is_match(get_pixel_shader(wmo.materials[get_batch_material(batch)]))) ?? false;
};

const has_glow = (wmo, group) => has_shader(wmo, group, shader => WMO_GLOW_SHADERS.has(shader));
const has_layers = (wmo, group) => has_shader(wmo, group, shader => shader === WMO_LAYERED_SHADER);

/**
 * Get what the Blender extension needs for the glows, layers and light of a WMO, as OBJ files have no place for it.
 * @param {WMOLoader} wmo
 * @param {Array<WMOLoader>} groups - Groups which are in the OBJ, in the same order.
 * @param {OBJWriter} obj
 * @returns {object|undefined} Encoded arrays with an entry for each vertex in the OBJ.
 */
const get_vertex_data = (wmo, groups, obj) => {
	const has_glows = groups.some(group => has_glow(wmo, group));
	const group_lights = groups.map(group => get_baked_light(wmo, group));
	const is_lit = group_lights.some(light => light !== null);

	// only the first UV layer is part of OBJ files by default
	const needed_layers = groups.some(group => has_layers(wmo, group)) ? 4 : has_glows ? 2 : 1;
	const layer_count = Math.min(needed_layers, Math.max(...groups.map(group => group.uvs?.length ?? 0)));
	if (!has_glows && !is_lit && layer_count <= obj.uvs.length)
		return undefined;

	const indices = obj.getVertexIndices();
	const strength = has_glows ? Buffer.alloc(indices.length, 255) : null;

	// a byte for each color, where 255 is twice the brightness of the texture
	const light = is_lit ? Buffer.alloc(indices.length * 3) : null;

	const uvs = [];
	for (let layer = Math.max(obj.uvs.length, 1); layer < layer_count; layer++)
		uvs[layer] = new Float32Array(indices.length * 2);

	let start = 0;
	let position = 0;
	for (const [group_index, group] of groups.entries()) {
		const end = start + group.vertices.length / 3;
		const colors = get_blend_colors(group);
		const group_light = group_lights[group_index];

		for (; position < indices.length && indices[position] < end; position++) {
			const index = indices[position] - start;

			// without a second set of vertex colors, glows have their full strength
			if (strength && colors)
				strength[position] = colors[index * 4 + 3];

			for (let i = 0; group_light && i < 3; i++)
				light[position * 3 + i] = Math.round(group_light[index * 3 + i] * 127.5);

			// groups which do not have a layer get the same values as in OBJ files
			uvs.forEach((uv, layer) => {
				const group_uv = group.uvs?.[layer];
				uv[position * 2] = group_uv?.[index * 2] ?? 0;
				uv[position * 2 + 1] = 1 - (group_uv?.[index * 2 + 1] ?? 0);
			});
		}

		start = end;
	}

	const [, uv, uv3, uv4] = uvs.map(values => Buffer.from(values.buffer).toString('base64'));
	return {
		vertices: indices.length,
		strength: strength?.toString('base64'),
		light: light?.toString('base64'),
		uv, uv3, uv4
	};
};

/**
 * Describe how the game renders a material, for inclusion in glTF exports.
 * @param {object} material
 * @param {Map} textureMap
 * @returns {object|undefined}
 */
const get_render_state = (material, textureMap) => {
	if (!material)
		return undefined;

	// glTF images are written in the order of the texture map.
	const texture_keys = [...textureMap.keys()];
	const get_images = textures => textures.map(id => texture_keys.indexOf(id));
	const is_layered = get_pixel_shader(material) === WMO_LAYERED_SHADER;
	return {
		blend: material.blendMode,
		flags: material.flags,
		shader: get_pixel_shader(material),
		nightColor: material.color1,
		images: get_images([material.texture1, material.texture2, material.texture3]),
		layers: is_layered ? get_images(get_layer_textures(material)) : undefined,
		heights: is_layered ? get_images(material.runtimeData) : undefined
	};
};

/**
 * Get the liquid of a WMO group for inclusion in metadata.
 * @param {WMOLoader} wmo
 * @param {WMOLoader} group
 * @returns {Promise<object|undefined>}
 */
const get_liquid_meta = async (wmo, group) => {
	if (!group.liquid)
		return undefined;

	const type_id = get_wmo_liquid_type(wmo.flags, group);
	return { ...group.liquid, typeID: type_id, category: await get_liquid_category(type_id) };
};

class WMOExporter {
	/**
	 * Construct a new WMOExporter instance.
	 * @param {BufferWrapper} data
	 * @param {string|number} fileID
	 */
	constructor(data, fileID) {
		this.wmo = new WMOLoader(data, fileID);
	}

	/**
	 * Set the mask used for group control.
	 * @param {Array} mask 
	 */
	setGroupMask(mask) {
		this.groupMask = mask;
	}

	/**
	 * Set the mask used for doodad set control.
	 */
	setDoodadSetMask(mask) {
		this.doodadSetMask = mask;
	}

	/**
	 * Export textures for this WMO.
	 * @param {string} out
	 * @param {?MTLWriter} mtl
	 * @param {ExportHelper}
	 * @param {boolean} [raw=false]
	 * @param {boolean} [glbMode=false]
	 * @param {boolean} [deferred=false] - only prepare to write textures, see write() of the results
	 * @returns {{ textureMap: Map, materialMap: Map, texture_buffers: Map, files_to_cleanup: Array }}
	 */
	async exportTextures(out, mtl = null, helper, raw = false, glbMode = false, deferred = false) {
		const config = core.config;

		const textureMap = new Map();
		const materialMap = new Map();
		const texture_buffers = new Map();
		const files_to_cleanup = [];

		if (!config.modelsExportTextures)
			return { textureMap, materialMap, texture_buffers, files_to_cleanup };

		// Ensure the WMO is loaded before reading materials.
		await this.wmo.load();

		const useAlpha = config.modelsExportAlpha;
		const usePosix = config.pathFormat === 'posix';
		const isClassic = !!this.wmo.textureNames;
		const materialCount = this.wmo.materials.length;

		helper.setCurrentTaskMax(materialCount);

		for (let i = 0; i < materialCount; i++) {
			if (helper.isCancelled())
				return;

			const material = this.wmo.materials[i];
			helper.setCurrentTaskValue(i);

			const materialTextures = [material.texture1, material.texture2, material.texture3];

			// shader 23 (pixel shader 20): competitive 4-layer blend using
			// texture2..flags3 as diffuse and runtimeData[0..3] as height maps.
			// texture2 is the first diffuse layer sampled at UV0.
			const is_shader23 = material.shader == 23;
			if (is_shader23) {
				materialTextures.push(material.flags3);
				materialTextures.push(material.color3);
				materialTextures.push(material.runtimeData[0]);
				materialTextures.push(material.runtimeData[1]);
				materialTextures.push(material.runtimeData[2]);
				materialTextures.push(material.runtimeData[3]);
			}

			for (const materialTexture of materialTextures) {
				// Skip unused material slots.
				if (materialTexture === 0)
					continue;

				let fileDataID = 0;
				let fileName;

				if (isClassic) {
					// Classic, lookup fileDataID using file name.
					fileName = this.wmo.textureNames[materialTexture];
					fileDataID = listfile.getByFilename(fileName) ?? 0;

					// Remove all whitespace from exported textures due to MTL incompatibility.
					if (config.removePathSpaces)
						fileName = fileName.replace(/\s/g, '');
				} else {
					// Retail, use fileDataID directly.
					fileDataID = materialTexture;
				}

				// Skip unknown/missing files.
				if (fileDataID === 0)
					continue;

				try {
					let texFile = fileDataID + (raw ? '.blp' : '.png');
					let texPath = path.join(path.dirname(out), texFile);

					// Default MTl name to the file ID (prefixed for Maya).
					let matName = 'mat_' + fileDataID;

					// Attempt to get the file name if we don't already have it.
					if (fileName === undefined)
						fileName = listfile.getByID(fileDataID);

					// If we have a valid file name, use it for the material name.
					if (fileName !== undefined) {
						matName = 'mat_' + path.basename(fileName.toLowerCase(), '.blp');
						
						// Remove spaces from material name for MTL compatibility.
						if (core.config.removePathSpaces)
							matName = matName.replace(/\s/g, '');
					}

					// Map texture files relative to shared directory.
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
						texFile = path.relative(path.dirname(out), texPath);
					}

					const file_existed = await generics.fileExists(texPath);
					const options = { raw, mask: useAlpha ? 0b1111 : 0b0111 };
					let write = textureMap.get(fileDataID)?.write;

					if (glbMode && !raw) {
						// glb mode: convert to PNG buffer without writing
						if (!texture_buffers.has(fileDataID)) {
							texture_buffers.set(fileDataID, await get_texture(fileDataID, options.mask));
							log.write('Buffering WMO texture %d for GLB embedding', fileDataID);

							if (!file_existed)
								files_to_cleanup.push(texPath);
						}
					} else if (deferred) {
						if (config.overwriteFiles || !file_existed)
							write ??= await prepare_texture(helper, fileDataID, texPath, options);
					} else if ((config.overwriteFiles || !file_existed) && await write_texture(helper, fileDataID, texPath, options)) {
						log.write('Exported WMO texture %d -> %s', fileDataID, texPath);
					} else {
						log.write('Skipping WMO texture export %s (already exported this run or exists)', texPath);
					}

					if (usePosix)
						texFile = ExportHelper.win32ToPosix(texFile);

					mtl?.addMaterial(matName, texFile);
					textureMap.set(fileDataID, { matPathRelative: texFile, matPath: texPath, matName, write });

					// shader 23: use texture2 (first competitive diffuse layer at UV0)
					// other shaders: use the first available texture
					if (!materialMap.has(i) && (!is_shader23 || materialTexture === material.texture2))
						materialMap.set(i, matName);
				} catch (e) {
					recorder.warn('Failed to export texture %d for WMO: %s', fileDataID, e.message);
				}
			}
		}

		return { textureMap, materialMap, texture_buffers, files_to_cleanup };
	}

	/**
	 * Export the collision of groups, if enabled. Nothing is written if they have none.
	 * @param {OBJWriter|STLWriter} writer
	 * @param {Array<WMOLoader>} groups
	 * @param {string} type - Type of the file in the manifest.
	 * @param {Array} [fileManifest]
	 * @param {ExportSpace} [space] - Units and front to export it with, for files that belong to a converted model.
	 */
	async exportCollision(writer, groups, type, fileManifest, space = new ExportSpace()) {
		if (!core.config.modelsExportCollision)
			return;

		const vertices = [];
		const normals = [];

		for (const group of groups) {
			// the game has no collision for these, regardless of their triangles.
			if (!group.materialInfo || (group.flags & GROUP_FLAG_UNREACHABLE) !== 0)
				continue;

			const ofs = vertices.length / 3;
			const indices = [];

			for (let i = 0, n = group.materialInfo.length; i < n; i++) {
				if (is_collidable(group.materialInfo[i])) {
					for (let j = i * 3; j < i * 3 + 3; j++)
						indices.push(group.indices[j] + ofs);
				}
			}

			if (indices.length === 0)
				continue;

			for (let i = 0, n = group.vertices.length; i < n; i++) {
				vertices.push(group.vertices[i]);
				normals.push(group.normals[i]);
			}

			writer.addMesh(this.wmo.groupNames[group.nameOfs], indices);
		}

		if (vertices.length === 0)
			return;

		writer.setVertArray(space.positions(vertices));
		writer.setNormalArray(space.normals(normals));

		await writer.write(core.config.overwriteFiles);
		fileManifest?.push({ type, fileDataID: this.wmo.fileDataID, file: writer.out });
	}

	/**
	 * Export the WMO model as a GLTF file.
	 * @param {string} out 
	 * @param {ExportHelper} helper 
	 */
	async exportAsGLTF(out, helper, format = 'gltf') {
		const ext = format === 'glb' ? '.glb' : '.gltf';
		const outFile = ExportHelper.replaceExtension(out, ext);

		// Skip export if file exists and overwriting is disabled.
		if (!core.config.overwriteFiles && await generics.fileExists(outFile))
			return log.write('Skipping %s export of %s (already exists, overwrite disabled)', format.toUpperCase(), outFile);

		const wmo_name = path.basename(outFile, ext);
		const gltf = new GLTFWriter(out, wmo_name);

		const groupMask = this.groupMask;

		log.write('Exporting WMO model %s as %s: %s', wmo_name, format.toUpperCase(), outFile);

		await this.wmo.load();

		helper.setCurrentTaskName(wmo_name + ' textures');
		const texMaps = await this.exportTextures(out, null, helper, false, format === 'glb', format === 'gltf' && core.config.exportSimpleMaterials);

		if (helper.isCancelled())
			return;

		const gltf_texture_lookup = new Map();
		const texture_map_fids = [...texMaps.textureMap.keys()];
		for (let i = 0; i < texture_map_fids.length; i++)
			gltf_texture_lookup.set(i, texture_map_fids[i]);

		gltf.setTextureMap(texMaps.textureMap);
		if (format === 'glb')
			gltf.setTextureBuffers(texMaps.texture_buffers);

		const groups = [];
		let nInd = 0;

		let mask;

		// Map our user-facing group mask to a WMO mask.
		if (groupMask) {
			mask = new Set();
			for (const group of groupMask) {
				if (group.checked) {
					// Add the group index to the mask.
					mask.add(group.groupIndex);
				}
			}
		}

		// Iterate over the groups once to calculate the total size of our
		// vertex/normal/uv arrays allowing for pre-allocation.
		for (let i = 0, n = this.wmo.groupCount; i < n; i++) {
			const group = await this.wmo.getGroup(i);

			// Skip empty groups.
			if (!group.renderBatches?.length)
				continue;

			// Skip masked groups.
			if (mask && !mask?.has(i))
				continue;

			// 3 vertices per indices.
			nInd += group.vertices.length / 3;

			// Store the valid groups for quicker iteration later.
			groups.push(group);
		}

		const vertices = new Array(nInd * 3);
		const normals = new Array(nInd * 3);

		const uv_maps = [];
		const glow_strength = groups.some(group => has_glow(this.wmo, group)) ? new Array(nInd).fill(1) : null;
		const group_lights = groups.map(group => get_baked_light(this.wmo, group));
		const baked_light = group_lights.some(light => light !== null) ? new Float32Array(nInd * 3) : null;
		const is_layered = !core.config.exportSimpleMaterials && groups.some(group => group.colors2 && has_layers(this.wmo, group));
		const layer_weights = is_layered ? new Float32Array(nInd * 4) : null;

		// With simple materials, everything has the first UV map. Where one of the others is needed, copies
		// of the vertices have it instead.
		const use_layer = (group, triangles, layer, ofs) => {
			if (layer === 0)
				return triangles.map(index => index + ofs);

			const copies = new Map();
			return triangles.map(index => {
				if (!copies.has(index)) {
					const start = (index + ofs) * 3;
					copies.set(index, vertices.length / 3);
					vertices.push(...vertices.slice(start, start + 3));
					normals.push(...normals.slice(start, start + 3));
					uv_maps[0].push(...group.uvs[layer].slice(index * 2, index * 2 + 2));
				}

				return copies.get(index);
			});
		};

		// Iterate over groups again and fill the allocated arrays.
		let indOfs = 0;
		for (const [group_index, group] of groups.entries()) {
			const indCount = group.vertices.length / 3;

			const vertOfs = indOfs * 3;
			const groupVertices = group.vertices;
			for (let i = 0, n = groupVertices.length; i < n; i++)
				vertices[vertOfs + i] = groupVertices[i];

			// Normal and vertices should match, so reuse vertOfs here.
			const groupNormals = group.normals;
			for (let i = 0, n = groupNormals.length; i < n; i++)
				normals[vertOfs + i] = groupNormals[i];

			const uv_ofs = indOfs * 2;

			if (group.uvs) {
				for (let i = 0, n = group.uvs.length; i < n; i++) {
					if (!uv_maps[i])
						uv_maps[i] = new Array(nInd * 2).fill(0);

					const uv = group.uvs[i];
					const uv_map = uv_maps[i];
					for (let i = 0, n = uv.length; i < n; i++)
						uv_map[uv_ofs + i] = uv[i];
				}
			}

			// Without a second set of vertex colors, glows have their full strength.
			const glow_colors = get_blend_colors(group);
			for (let i = 0; glow_strength && glow_colors && i < indCount; i++)
				glow_strength[indOfs + i] = glow_colors[i * 4 + 3] / 255;

			if (group_lights[group_index] !== null)
				baked_light.set(group_lights[group_index], vertOfs);

			// BGRA to RGBA
			for (let i = 0; layer_weights && group.colors2 && i < indCount * 4; i++)
				layer_weights[indOfs * 4 + i] = group.colors2[i % 4 === 3 ? i : i + 2 - i % 4 * 2] / 255;

			const groupName = this.wmo.groupNames[group.nameOfs];

			// Load all render batches into the mesh.
			for (let bI = 0, bC = group.renderBatches.length; bI < bC; bI++) {
				const batch = group.renderBatches[bI];
				const matID = ((batch.flags & 2) === 2) ? batch.possibleBox2[2] : batch.materialID;
				const material = this.wmo.materials[matID];

				if (core.config.exportSimpleMaterials && get_pixel_shader(material) === WMO_LAYERED_SHADER && group.colors2) {
					const layers = get_layer_textures(material).map((id, layer) => group.uvs?.[layer] && texMaps.textureMap.get(id)?.matName);

					if (layers.some(name => name)) {
						const triangles = Array.from(group.indices.slice(batch.firstFace, batch.firstFace + batch.numFaces));
						for (const [layer, indices] of SimpleMaterials.split_layers(triangles, group.colors2, layers.map(name => name !== undefined)))
							gltf.addMesh(groupName + bI + '_' + layer, use_layer(group, indices, layer, indOfs), layers[layer], undefined, get_gltf_surface(material), undefined, get_render_state(material, texMaps.textureMap));

						continue;
					}
				}

				const indices = new Array(batch.numFaces);
				for (let i = 0; i < batch.numFaces; i++)
					indices[i] = group.indices[batch.firstFace + i] + indOfs;

				gltf.addMesh(groupName + bI, indices, texMaps.materialMap.get(matID), undefined, get_gltf_surface(material), undefined, get_render_state(material, texMaps.textureMap));
			}

			indOfs += indCount;
		}

		gltf.setVerticesArray(vertices);
		gltf.setNormalArray(normals);
		
		for (const uv_map of uv_maps)
			gltf.addUVArray(uv_map);

		if (glow_strength)
			gltf.setGlowStrength(glow_strength);

		if (baked_light)
			gltf.setBakedLight(baked_light);

		if (layer_weights)
			gltf.setLayerWeights(layer_weights);

		// TODO: Add support for exporting doodads inside a GLTF WMO.

		await gltf.write(core.config.overwriteFiles, format);
		await this.exportCollision(new OBJWriter(ExportHelper.replaceExtension(out, '.phys.obj')), groups, 'PHYS_OBJ', undefined, gltf.space);
	}

	/**
	 * Export the WMO model as a WaveFront OBJ.
	 * @param {string} out
	 * @param {ExportHelper} helper
	 * @param {Array} fileManifest
	 */
	async exportAsOBJ(out, helper, fileManifest, split_groups = false) {
		if (split_groups) {
			await this.exportGroupsAsSeparateOBJ(out, helper, fileManifest);
			return;
		}

		const config = core.config;
		const casc = core.view.casc;
		const obj = new OBJWriter(out);
		obj.flip_uvs = true;
		const mtl = new MTLWriter(ExportHelper.replaceExtension(out, '.mtl'));

		const groupMask = this.groupMask;
		const doodadSetMask = this.doodadSetMask;

		const wmoName = path.basename(out, '.obj');
		obj.setName(wmoName);

		log.write('Exporting WMO model %s as OBJ: %s', wmoName, out);

		const wmo = this.wmo;
		await wmo.load();

		helper.setCurrentTaskName(wmoName + ' textures');

		const texMaps = await this.exportTextures(out, mtl, helper);

		if (helper.isCancelled())
			return;
			
		const materialMap = texMaps.materialMap;
		const textureMap = texMaps.textureMap;

		for (const [texFileDataID, texInfo] of textureMap)
			fileManifest?.push({ type: 'PNG', fileDataID: texFileDataID, file: texInfo.matPath });

		const groups = [];
		let nInd = 0;
		let maxLayerCount = 0;

		let mask;

		// Map our user-facing group mask to a WMO mask.
		if (groupMask) {
			mask = new Set();
			for (const group of groupMask) {
				if (group.checked) {
					// Add the group index to the mask.
					mask.add(group.groupIndex);
				}
			}
		}
	
		helper.setCurrentTaskName(wmoName + ' groups');
		helper.setCurrentTaskMax(wmo.groupCount);

		// Iterate over the groups once to calculate the total size of our
		// vertex/normal/uv arrays allowing for pre-allocation.
		for (let i = 0, n = wmo.groupCount; i < n; i++) {
			// Abort if the export has been cancelled.
			if (helper.isCancelled())
				return;

			helper.setCurrentTaskValue(i);

			const group = await wmo.getGroup(i);

			// Skip empty groups.
			if (!group.renderBatches || group.renderBatches.length === 0)
				continue;

			// Skip masked groups.
			if (mask && !mask.has(i))
				continue;

			// 3 verts per indices.
			nInd += group.vertices.length / 3;

			// UV counts vary between groups, allocate for the max.
			maxLayerCount = Math.max(group.uvs.length, maxLayerCount);

			// Store the valid groups for quicker iteration later.
			groups.push(group);
		}

		// Restrict to first UV layer if additional UV layers are not enabled.
		if (!core.config.modelsExportUV2 && ExportHelper.stagingDirectory === null)
			maxLayerCount = Math.min(maxLayerCount, 1);

		const vertsArray = new Float32Array(nInd * 3);
		const normalsArray = new Float32Array(nInd * 3);
		const uvArrays = new Array(maxLayerCount);

		// Create all necessary UV layer arrays.
		for (let i = 0; i < maxLayerCount; i++)
			uvArrays[i] = new Float32Array(nInd * 2);

		// colors2 provides vertex blend weights for shader 20.
		const hasColors2 = groups.some(g => g.colors2);
		const colorsArray = hasColors2 ? new Float64Array(nInd * 4) : null;

		// Iterate over groups again and fill the allocated arrays.
		let indOfs = 0;
		for (const group of groups) {
			const indCount = group.vertices.length / 3;

			const vertOfs = indOfs * 3;
			const groupVerts = group.vertices;
			for (let i = 0, n = groupVerts.length; i < n; i++)
				vertsArray[vertOfs + i] = groupVerts[i];

			// Normals and vertices should match, so re-use vertOfs here.
			const groupNormals = group.normals;
			for (let i = 0, n = groupNormals.length; i < n; i++)
				normalsArray[vertOfs + i] = groupNormals[i];

			const uvsOfs = indOfs * 2;
			const groupUVs = group.uvs ?? [];
			const uvCount = indCount * 2;

			// Write to all UV layers, even if we have no data.
			for (let i = 0; i < maxLayerCount; i++) {
				const uv = groupUVs[i];
				for (let j = 0; j < uvCount; j++)
					uvArrays[i][uvsOfs + j] = uv?.[j] ?? 0;
			}

			// colors2 (BGRA uint8) → RGBA float for shader 20 blend weights.
			if (colorsArray && group.colors2) {
				const colorOfs = indOfs * 4;
				const src = group.colors2;
				for (let i = 0; i < indCount; i++) {
					const si = i * 4, di = colorOfs + i * 4;
					colorsArray[di] = src[si + 2] / 255;
					colorsArray[di + 1] = src[si + 1] / 255;
					colorsArray[di + 2] = src[si] / 255;
					colorsArray[di + 3] = src[si + 3] / 255;
				}
			}

			const groupName = wmo.groupNames[group.nameOfs];

			// Load all render batches into the mesh.
			for (let bI = 0, bC = group.renderBatches.length; bI < bC; bI++) {
				const batch = group.renderBatches[bI];
				const indices = new Uint32Array(batch.numFaces);

				for (let i = 0; i < batch.numFaces; i++)
					indices[i] = group.indices[batch.firstFace + i] + indOfs;

				const matID = ((batch.flags & 2) === 2) ? batch.possibleBox2[2] : batch.materialID;
				obj.addMesh(groupName + bI, indices, materialMap.get(matID));
			}

			indOfs += indCount;
		}

		obj.setVertArray(vertsArray);
		obj.setNormalArray(normalsArray);

		for (const arr of uvArrays)
			obj.addUVArray(arr);

		if (colorsArray)
			obj.setColorArray(colorsArray);

		const csvPath = ExportHelper.replaceExtension(out, '_ModelPlacementInformation.csv');
		if (config.overwriteFiles || !await generics.fileExists(csvPath)) {
			const useAbsolute = core.config.enableAbsoluteCSVPaths;
			const usePosix = core.config.pathFormat === 'posix';
			const outDir = path.dirname(out);
			const csv = new CSVWriter(csvPath);
			csv.addField('ModelFile', 'PositionX', 'PositionY', 'PositionZ', 'RotationW', 'RotationX', 'RotationY', 'RotationZ', 'ScaleFactor', 'DoodadSet', 'FileDataID', 'SourceFile');

			// Doodad sets.
			for (const { set, doodads } of get_chosen_doodads(wmo, doodadSetMask)) {
				const count = doodads.length;
				log.write('Exporting WMO doodad set %s with %d doodads...', set.name, count);

				helper.setCurrentTaskName(wmoName + ', doodad set ' + set.name);
				helper.setCurrentTaskMax(count);

				for (let i = 0; i < count; i++) {
					// Abort if the export has been cancelled.
					if (helper.isCancelled())
						return;

					helper.setCurrentTaskValue(i);

					const doodad = doodads[i];
					let fileDataID = 0;
					let fileName;
		
					if (wmo.fileDataIDs) {
						// Retail, use fileDataID and lookup the filename.
						fileDataID = wmo.fileDataIDs[doodad.offset];
						fileName = listfile.getByID(fileDataID);
					} else {
						// Classic, use fileName and lookup the fileDataID.
						fileName = wmo.doodadNames[doodad.offset];
						fileDataID = listfile.getByFilename(fileName) || 0;
					}
		
					if (fileDataID > 0) {
						try {
							if (fileName !== undefined) {
								// Replace M2 extension with OBJ.
								fileName = ExportHelper.replaceExtension(fileName, '.obj');
							} else {
								// Handle unknown files.
								fileName = listfile.formatUnknownFile(fileDataID, '.obj');
							}

							let m2Path;
							if (core.config.enableSharedChildren)
								m2Path = ExportHelper.getExportPath(fileName);
							else
								m2Path = ExportHelper.replaceFile(out, fileName);

							// Only export doodads that are not already exported.
							if (!doodadCache.has(fileDataID)) {
								const data = await casc.getFile(fileDataID);
								const modelMagic = data.readUInt32LE();
								data.seek(0);
								if (modelMagic == constants.MAGIC.MD21) {
									const m2Export = new M2Exporter(data, undefined, fileDataID);
									await m2Export.exportAsOBJ(m2Path, core.config.modelsExportCollision, helper);
								} else if (modelMagic == constants.MAGIC.M3DT) {
									const m3Export = new M3Exporter(data, undefined, fileDataID);
									await m3Export.exportAsOBJ(m2Path, core.config.modelsExportCollision, helper);
								}
								
								// Abort if the export has been cancelled.
								if (helper.isCancelled())
									return;

								doodadCache.add(fileDataID);
							}

							let modelPath = path.relative(outDir, m2Path);

							if (useAbsolute === true)
								modelPath = path.resolve(outDir, modelPath);

							if (usePosix)
								modelPath = ExportHelper.win32ToPosix(modelPath);

							csv.addRow({
								ModelFile: modelPath,
								PositionX: doodad.position[0],
								PositionY: doodad.position[1],
								PositionZ: doodad.position[2],
								RotationW: doodad.rotation[3],
								RotationX: doodad.rotation[0],
								RotationY: doodad.rotation[1],
								RotationZ: doodad.rotation[2],
								ScaleFactor: doodad.scale,
								DoodadSet: set.name,
								FileDataID: fileDataID,
								SourceFile: listfile.getByIDOrUnknown(fileDataID, '.m2')
							});
						} catch (e) {
							recorder.warn('Failed to load doodad %d for %s: %s', fileDataID, set.name, e.message);
						}
					}
				}
			}

			await csv.write();
			recorder.add_contents(csv.out, () => ({ placed_objects: csv.rows.length }));
			fileManifest?.push({ type: 'PLACEMENT', fileDataID: this.wmo.fileDataID, file: csv.out });
		} else {
			log.write('Skipping model placement export %s (file exists, overwrite disabled)', csvPath);
		}

		if (!mtl.isEmpty)
			obj.setMaterialLibrary(path.basename(mtl.out));

		await obj.write(config.overwriteFiles);
		fileManifest?.push({ type: 'OBJ', fileDataID: this.wmo.fileDataID, file: obj.out });

		await mtl.write(config.overwriteFiles);
		fileManifest?.push({ type: 'MTL', fileDataID: this.wmo.fileDataID, file: mtl.out });

		await this.exportCollision(new OBJWriter(ExportHelper.replaceExtension(out, '.phys.obj')), groups, 'PHYS_OBJ', fileManifest);

		const vertex_data = get_vertex_data(wmo, groups, obj);
		if (core.config.exportWMOMeta || ExportHelper.stagingDirectory !== null) {
			helper.clearCurrentTask();
			helper.setCurrentTaskName(wmoName + ', writing meta data');

			// the Blender extension has no use for some of it, which is most of the size.
			const is_staged = staging.contains(out);

			const json = new JSONWriter(ExportHelper.replaceExtension(out, '.json'));
			json.addProperty('fileType', 'wmo');
			json.addProperty('fileDataID', wmo.fileDataID);
			json.addProperty('fileName', wmo.fileName);
			json.addProperty('version', wmo.version);
			json.addProperty('counts', {
				material: wmo.materialCount,
				group: wmo.groupCount,
				portal: wmo.portalCount,
				light: wmo.lightCount,
				model: wmo.modelCount,
				doodad: wmo.doodadCount,
				set: wmo.setCount,
				lod: wmo.lodCount
			});
			
			json.addProperty('portalVertices', wmo.portalVertices);
			json.addProperty('portalInfo', wmo.portalInfo);
			json.addProperty('portalMapObjectRef', wmo.mopr);
			json.addProperty('ambientColor', wmo.ambientColor);
			json.addProperty('wmoID', wmo.wmoID);
			json.addProperty('boundingBox1', wmo.boundingBox1);
			json.addProperty('boundingBox2', wmo.boundingBox2);
			json.addProperty('fog', wmo.fogs);
			json.addProperty('flags', wmo.flags);

			const groups = Array(wmo.groups.length);
			for (let i = 0, n = wmo.groups.length; i < n; i++) {
				const group = wmo.groups[i];
				groups[i] = {
					groupName: wmo.groupNames[group.nameOfs],
					groupDescription: wmo.groupNames[group.descOfs],
					enabled: !mask || mask.has(i),
					version: group.version,
					flags: group.flags,
					ambientColor: group.ambientColor,
					boundingBox1: group.boundingBox1,
					boundingBox2: group.boundingBox2,
					numPortals: group.numPortals,
					numBatchesA: group.numBatchesA,
					numBatchesB: group.numBatchesB,
					numBatchesC: group.numBatchesC,
					liquidType: group.liquidType,
					groupID: group.groupID,
					materialInfo: is_staged ? undefined : group.materialInfo,
					renderBatches: group.renderBatches,
					vertexColours: is_staged ? undefined : group.vertexColours,
					colors2: is_staged ? undefined : group.colors2,
					liquid: await get_liquid_meta(wmo, group)
				};
			}

			// Create a textures array and push every unique fileDataID from the
			// material stack, expanded with file name/path data for external QoL.
			const textures = [];
			const textureCache = new Set();
			for (const material of wmo.materials) {
				const materialTextures = [material.texture1, material.texture2, material.texture3];

				material.vertexShader = WMOShaderMapper.WMOShaderMap[material.shader].VertexShader;
				material.pixelShader = WMOShaderMapper.WMOShaderMap[material.shader].PixelShader;

				if (material.pixelShader == 19) {
					materialTextures.push(material.color2);
					materialTextures.push(material.flags3);
					materialTextures.push(material.runtimeData[0]);
				} else if (material.pixelShader == 20) {
					materialTextures.push(material.color3);
					materialTextures.push(material.flags3);
					for (const rtdTexture of material.runtimeData)
						materialTextures.push(rtdTexture);
				}

				for (const materialTexture of materialTextures) {
					if (materialTexture === 0 || textureCache.has(materialTexture))
						continue;

					const textureEntry = textureMap.get(materialTexture);

					textureCache.add(materialTexture);
					textures.push({
						fileDataID: materialTexture,
						fileNameInternal: listfile.getByID(materialTexture),
						fileNameExternal: textureEntry?.matPathRelative,
						mtlName: textureEntry?.matName
					});
				}
			}

			json.addProperty('groups', groups);
			json.addProperty('groupNames', Object.values(wmo.groupNames));
			json.addProperty('groupInfo', wmo.groupInfo);
			json.addProperty('textures', textures);
			json.addProperty('materials', wmo.materials);
			json.addProperty('doodadSets', wmo.doodadSets);
			json.addProperty('fileDataIDs', wmo.fileDataIDs);
			json.addProperty('doodads', is_staged ? undefined : wmo.doodads);
			json.addProperty('groupIDs', wmo.groupIDs);
			json.addProperty('vertexData', vertex_data);

			await json.write(config.overwriteFiles);
			fileManifest?.push({ type: 'META', fileDataID: this.wmo.fileDataID, file: json.out });
		}
	}

	/**
	 * Export the WMO model as an STL file.
	 * @param {string} out
	 * @param {ExportHelper} helper
	 * @param {Array} fileManifest
	 */
	async exportAsSTL(out, helper, fileManifest) {
		const config = core.config;
		const stl = new STLWriter(out);

		const groupMask = this.groupMask;

		const wmoName = path.basename(out, '.stl');
		stl.setName(wmoName);

		log.write('Exporting WMO model %s as STL: %s', wmoName, out);

		const wmo = this.wmo;
		await wmo.load();

		const groups = [];
		let nInd = 0;

		let mask;

		// map our user-facing group mask to a wmo mask
		if (groupMask) {
			mask = new Set();
			for (const group of groupMask) {
				if (group.checked)
					mask.add(group.groupIndex);
			}
		}

		helper.setCurrentTaskName(wmoName + ' groups');
		helper.setCurrentTaskMax(wmo.groupCount);

		// iterate over the groups once to calculate the total size
		for (let i = 0, n = wmo.groupCount; i < n; i++) {
			if (helper.isCancelled())
				return;

			helper.setCurrentTaskValue(i);

			const group = await wmo.getGroup(i);

			// skip empty groups
			if (!group.renderBatches || group.renderBatches.length === 0)
				continue;

			// skip masked groups
			if (mask && !mask.has(i))
				continue;

			// 3 verts per indices
			nInd += group.vertices.length / 3;

			// store the valid groups for quicker iteration later
			groups.push(group);
		}

		const vertsArray = new Float32Array(nInd * 3);
		const normalsArray = new Float32Array(nInd * 3);

		// iterate over groups again and fill the allocated arrays
		let indOfs = 0;
		for (const group of groups) {
			const indCount = group.vertices.length / 3;

			const vertOfs = indOfs * 3;
			const groupVerts = group.vertices;
			for (let i = 0, n = groupVerts.length; i < n; i++)
				vertsArray[vertOfs + i] = groupVerts[i];

			// normals and vertices should match, so re-use vertOfs here
			const groupNormals = group.normals;
			for (let i = 0, n = groupNormals.length; i < n; i++)
				normalsArray[vertOfs + i] = groupNormals[i];

			const groupName = wmo.groupNames[group.nameOfs];

			// load all render batches into the mesh
			for (let bI = 0, bC = group.renderBatches.length; bI < bC; bI++) {
				const batch = group.renderBatches[bI];
				const indices = new Uint32Array(batch.numFaces);

				for (let i = 0; i < batch.numFaces; i++)
					indices[i] = group.indices[batch.firstFace + i] + indOfs;

				stl.addMesh(groupName + bI, indices);
			}

			indOfs += indCount;
		}

		stl.setVertArray(vertsArray);
		stl.setNormalArray(normalsArray);

		await stl.write(config.overwriteFiles);
		fileManifest?.push({ type: 'STL', fileDataID: this.wmo.fileDataID, file: stl.out });

		await this.exportCollision(new STLWriter(ExportHelper.replaceExtension(out, '.phys.stl')), groups, 'PHYS_STL', fileManifest);
	}

	/**
	 * export each wmo group as separate obj file
	 * @param {string} out
	 * @param {ExportHelper} helper
	 * @param {Array} fileManifest
	 */
	async exportGroupsAsSeparateOBJ(out, helper, fileManifest) {
		const casc = core.view.casc;
		const config = core.config;

		const groupMask = this.groupMask;
		const doodadSetMask = this.doodadSetMask;

		const wmo = this.wmo;
		await wmo.load();

		const wmoName = path.basename(out, '.obj');
		const outDir = path.dirname(out);

		log.write('exporting wmo model %s as split obj: %s', wmoName, out);

		// export textures once, shared across all groups
		helper.setCurrentTaskName(wmoName + ' textures');

		const sharedMTL = new MTLWriter(ExportHelper.replaceExtension(out, '.mtl'));
		const texMaps = await this.exportTextures(out, sharedMTL, helper);

		if (helper.isCancelled())
			return;

		const textureMap = texMaps.textureMap;
		const materialMap = texMaps.materialMap;

		for (const [texFileDataID, texInfo] of textureMap)
			fileManifest?.push({ type: 'PNG', fileDataID: texFileDataID, file: texInfo.matPath });

		// build group mask
		let mask;
		if (groupMask) {
			mask = new Set();
			for (const group of groupMask) {
				if (group.checked)
					mask.add(group.groupIndex);
			}
		}

		helper.setCurrentTaskName(wmoName + ' groups');
		helper.setCurrentTaskMax(wmo.groupCount);

		// export each group separately
		for (let i = 0, n = wmo.groupCount; i < n; i++) {
			if (helper.isCancelled())
				return;

			helper.setCurrentTaskValue(i);

			const group = await wmo.getGroup(i);

			// skip empty groups
			if (!group.renderBatches || group.renderBatches.length === 0)
				continue;

			// skip masked groups
			if (mask && !mask.has(i))
				continue;

			const groupName = wmo.groupNames[group.nameOfs];
			const groupFileName = wmoName + '_' + groupName + '.obj';
			const groupOut = path.join(outDir, groupFileName);

			const obj = new OBJWriter(groupOut);
			obj.flip_uvs = true;
			obj.setName(groupFileName);

			log.write('exporting wmo group %s: %s', groupName, groupOut);

			// prepare arrays for this group
			const indCount = group.vertices.length / 3;
			const vertsArray = new Array(indCount * 3);
			const normalsArray = new Array(indCount * 3);

			// copy vertices
			const groupVerts = group.vertices;
			for (let j = 0, len = groupVerts.length; j < len; j++)
				vertsArray[j] = groupVerts[j];

			// copy normals
			const groupNormals = group.normals;
			for (let j = 0, len = groupNormals.length; j < len; j++)
				normalsArray[j] = groupNormals[j];

			// handle uv layers
			const groupUVs = group.uvs ?? [];
			const uvCount = indCount * 2;
			const maxLayerCount = config.modelsExportUV2 ? groupUVs.length : Math.min(groupUVs.length, 1);
			const uvArrays = new Array(maxLayerCount);

			for (let j = 0; j < maxLayerCount; j++) {
				uvArrays[j] = new Array(uvCount);
				const uv = groupUVs[j];
				for (let k = 0; k < uvCount; k++)
					uvArrays[j][k] = uv?.[k] ?? 0;
			}

			obj.setVertArray(vertsArray);
			obj.setNormalArray(normalsArray);

			for (const arr of uvArrays)
				obj.addUVArray(arr);

			// colors2 (BGRA uint8) → RGBA float for shader 20 blend weights.
			if (group.colors2) {
				const groupColorsArray = new Array(indCount * 4);
				const src = group.colors2;
				for (let j = 0; j < indCount; j++) {
					const si = j * 4, di = j * 4;
					groupColorsArray[di] = src[si + 2] / 255;
					groupColorsArray[di + 1] = src[si + 1] / 255;
					groupColorsArray[di + 2] = src[si] / 255;
					groupColorsArray[di + 3] = src[si + 3] / 255;
				}
				obj.setColorArray(groupColorsArray);
			}

			// add render batches
			for (let bI = 0, bC = group.renderBatches.length; bI < bC; bI++) {
				const batch = group.renderBatches[bI];
				const indices = new Array(batch.numFaces);

				for (let j = 0; j < batch.numFaces; j++)
					indices[j] = group.indices[batch.firstFace + j];

				const matID = ((batch.flags & 2) === 2) ? batch.possibleBox2[2] : batch.materialID;
				obj.addMesh(groupName + bI, indices, materialMap.get(matID));
			}

			if (!sharedMTL.isEmpty)
				obj.setMaterialLibrary(path.basename(sharedMTL.out));

			await obj.write(config.overwriteFiles);
			fileManifest?.push({ type: 'OBJ', fileDataID: this.wmo.fileDataID, file: obj.out });

			await this.exportCollision(new OBJWriter(ExportHelper.replaceExtension(groupOut, '.phys.obj')), [group], 'PHYS_OBJ', fileManifest);
		}

		// write shared mtl
		await sharedMTL.write(config.overwriteFiles);
		fileManifest?.push({ type: 'MTL', fileDataID: this.wmo.fileDataID, file: sharedMTL.out });

		// export doodad placement csv (shared across all groups)
		const csvPath = ExportHelper.replaceExtension(out, '_ModelPlacementInformation.csv');
		if (config.overwriteFiles || !await generics.fileExists(csvPath)) {
			const useAbsolute = config.enableAbsoluteCSVPaths;
			const usePosix = config.pathFormat === 'posix';
			const csv = new CSVWriter(csvPath);
			csv.addField('ModelFile', 'PositionX', 'PositionY', 'PositionZ', 'RotationW', 'RotationX', 'RotationY', 'RotationZ', 'ScaleFactor', 'DoodadSet', 'FileDataID', 'SourceFile');

			// doodad sets
			for (const { set, doodads } of get_chosen_doodads(wmo, doodadSetMask)) {
				const count = doodads.length;
				log.write('exporting wmo doodad set %s with %d doodads...', set.name, count);

				helper.setCurrentTaskName(wmoName + ', doodad set ' + set.name);
				helper.setCurrentTaskMax(count);

				for (let j = 0; j < count; j++) {
					if (helper.isCancelled())
						return;

					helper.setCurrentTaskValue(j);

					const doodad = doodads[j];
					let fileDataID = 0;
					let fileName;

					if (wmo.fileDataIDs) {
						fileDataID = wmo.fileDataIDs[doodad.offset];
						fileName = listfile.getByID(fileDataID);
					} else {
						fileName = wmo.doodadNames[doodad.offset];
						fileDataID = listfile.getByFilename(fileName) || 0;
					}

					if (fileDataID > 0) {
						try {
							if (fileName !== undefined) {
								fileName = ExportHelper.replaceExtension(fileName, '.obj');
							} else {
								fileName = listfile.formatUnknownFile(fileDataID, '.obj');
							}

							let m2Path;
							if (config.enableSharedChildren)
								m2Path = ExportHelper.getExportPath(fileName);
							else
								m2Path = ExportHelper.replaceFile(out, fileName);

							if (!doodadCache.has(fileDataID)) {
								const data = await casc.getFile(fileDataID);
								const modelMagic = data.readUInt32LE();
								data.seek(0);
								if (modelMagic == constants.MAGIC.MD21) {
									const m2Export = new M2Exporter(data, undefined, fileDataID);
									await m2Export.exportAsOBJ(m2Path, config.modelsExportCollision, helper);
								} else if (modelMagic == constants.MAGIC.M3DT) {
									const m3Export = new M3Exporter(data, undefined, fileDataID);
									await m3Export.exportAsOBJ(m2Path, config.modelsExportCollision, helper);
								}

								if (helper.isCancelled())
									return;

								doodadCache.add(fileDataID);
							}

							let modelPath = path.relative(outDir, m2Path);

							if (useAbsolute === true)
								modelPath = path.resolve(outDir, modelPath);

							if (usePosix)
								modelPath = ExportHelper.win32ToPosix(modelPath);

							csv.addRow({
								ModelFile: modelPath,
								PositionX: doodad.position[0],
								PositionY: doodad.position[1],
								PositionZ: doodad.position[2],
								RotationW: doodad.rotation[3],
								RotationX: doodad.rotation[0],
								RotationY: doodad.rotation[1],
								RotationZ: doodad.rotation[2],
								ScaleFactor: doodad.scale,
								DoodadSet: set.name,
								FileDataID: fileDataID,
								SourceFile: listfile.getByIDOrUnknown(fileDataID, '.m2')
							});
						} catch (e) {
							log.write('failed to load doodad %d for %s: %s', fileDataID, set.name, e.message);
						}
					}
				}
			}

			await csv.write();
			fileManifest?.push({ type: 'PLACEMENT', fileDataID: this.wmo.fileDataID, file: csv.out });
		} else {
			log.write('skipping model placement export %s (file exists, overwrite disabled)', csvPath);
		}

		// export meta if enabled
		if (config.exportWMOMeta) {
			helper.clearCurrentTask();
			helper.setCurrentTaskName(wmoName + ', writing meta data');

			const json = new JSONWriter(ExportHelper.replaceExtension(out, '.json'));
			json.addProperty('fileType', 'wmo');
			json.addProperty('fileDataID', wmo.fileDataID);
			json.addProperty('fileName', wmo.fileName);
			json.addProperty('version', wmo.version);
			json.addProperty('counts', {
				material: wmo.materialCount,
				group: wmo.groupCount,
				portal: wmo.portalCount,
				light: wmo.lightCount,
				model: wmo.modelCount,
				doodad: wmo.doodadCount,
				set: wmo.setCount,
				lod: wmo.lodCount
			});

			json.addProperty('portalVertices', wmo.portalVertices);
			json.addProperty('portalInfo', wmo.portalInfo);
			json.addProperty('portalMapObjectRef', wmo.mopr);
			json.addProperty('ambientColor', wmo.ambientColor);
			json.addProperty('wmoID', wmo.wmoID);
			json.addProperty('boundingBox1', wmo.boundingBox1);
			json.addProperty('boundingBox2', wmo.boundingBox2);
			json.addProperty('fog', wmo.fogs);
			json.addProperty('flags', wmo.flags);

			const groups = Array(wmo.groups.length);
			for (let i = 0, n = wmo.groups.length; i < n; i++) {
				const group = wmo.groups[i];
				groups[i] = {
					groupName: wmo.groupNames[group.nameOfs],
					groupDescription: wmo.groupNames[group.descOfs],
					enabled: !mask || mask.has(i),
					version: group.version,
					flags: group.flags,
					ambientColor: group.ambientColor,
					boundingBox1: group.boundingBox1,
					boundingBox2: group.boundingBox2,
					numPortals: group.numPortals,
					numBatchesA: group.numBatchesA,
					numBatchesB: group.numBatchesB,
					numBatchesC: group.numBatchesC,
					liquidType: group.liquidType,
					groupID: group.groupID,
					materialInfo: group.materialInfo,
					renderBatches: group.renderBatches,
					vertexColours: group.vertexColours,
					colors2: group.colors2,
					liquid: await get_liquid_meta(wmo, group)
				};
			}

			const textures = [];
			const textureCache = new Set();
			for (const material of wmo.materials) {
				const materialTextures = [material.texture1, material.texture2, material.texture3];

				if (material.shader == 23) {
					materialTextures.push(material.color3);
					materialTextures.push(material.flags3);
					materialTextures.push(material.runtimeData[0]);
					materialTextures.push(material.runtimeData[1]);
					materialTextures.push(material.runtimeData[2]);
					materialTextures.push(material.runtimeData[3]);
				}

				for (const materialTexture of materialTextures) {
					if (materialTexture === 0 || textureCache.has(materialTexture))
						continue;

					const textureEntry = textureMap.get(materialTexture);

					textureCache.add(materialTexture);
					textures.push({
						fileDataID: materialTexture,
						fileNameInternal: listfile.getByID(materialTexture),
						fileNameExternal: textureEntry?.matPathRelative,
						mtlName: textureEntry?.matName
					});
				}
			}

			json.addProperty('groups', groups);
			json.addProperty('groupNames', Object.values(wmo.groupNames));
			json.addProperty('groupInfo', wmo.groupInfo);
			json.addProperty('textures', textures);
			json.addProperty('materials', wmo.materials);
			json.addProperty('doodadSets', wmo.doodadSets);
			json.addProperty('fileDataIDs', wmo.fileDataIDs);
			json.addProperty('doodads', wmo.doodads);
			json.addProperty('groupIDs', wmo.groupIDs);

			await json.write(config.overwriteFiles);
			fileManifest?.push({ type: 'META', fileDataID: this.wmo.fileDataID, file: json.out });
		}
	}

	/**
	 *
	 * @param {string} out
	 * @param {ExportHelper} helper
	 * @param {Array} [fileManifest]
	 */
	async exportRaw(out, helper, fileManifest) {
		const casc = core.view.casc;
		const config = core.config;

		const manifestFile = ExportHelper.replaceExtension(out, '.manifest.json');
		const manifest = new JSONWriter(manifestFile);

		manifest.addProperty('fileDataID', this.wmo.fileDataID);

		// Write the raw WMO file with no conversion.
		if (this.wmo.data === undefined)
		{
			const wmoData = await casc.getFile(this.wmo.fileDataID)
			await wmoData.writeToFile(out);
		}
		else
		{
			await this.wmo.data.writeToFile(out);
		}
		
		fileManifest?.push({ type: 'WMO', fileDataID: this.wmo.fileDataID, file: out });

		await this.wmo.load();

		// Export raw textures.
		const textures = await this.exportTextures(out, null, helper, true);
		const texturesManifest = [];
		for (const [texFileDataID, texInfo] of textures.textureMap) {
			fileManifest?.push({ type: 'BLP', fileDataID: texFileDataID, file: texInfo.matPath });
			texturesManifest.push({ fileDataID: texFileDataID, file: path.relative(out, texInfo.matPath) });
		}

		manifest.addProperty('textures', texturesManifest);

		if (config.modelsExportWMOGroups) {
			const groupManifest = [];
			const wmoFileName = this.wmo.fileName;

			const lodCount = this.wmo.groupIDs.length / this.wmo.groupCount;

			let groupOffset = 0;
			for (let lodIndex = 0; lodIndex < lodCount; lodIndex++) {
				for (let groupIndex = 0; groupIndex < this.wmo.groupCount; groupIndex++) {
					// Abort if the export has been cancelled.
					if (helper.isCancelled())
						return;
	
					let groupName;
					if (lodIndex > 0)
						groupName = ExportHelper.replaceExtension(wmoFileName, '_' + groupIndex.toString().padStart(3, '0') + '_lod' + lodIndex + '.wmo');
					else
						groupName = ExportHelper.replaceExtension(wmoFileName, '_' + groupIndex.toString().padStart(3, '0') + '.wmo');
					
					const groupFileDataID = this.wmo.groupIDs?.[groupOffset] ?? listfile.getByFilename(groupName);
					groupOffset++;

					if (groupFileDataID === 0)
						continue;

					const groupData = await casc.getFile(groupFileDataID);
					
					let groupFile;
					if (config.enableSharedChildren)
						groupFile = ExportHelper.getExportPath(groupName);
					else
						groupFile = path.join(path.dirname(out), path.basename(groupName));
	
					await groupData.writeToFile(groupFile);
	
					fileManifest?.push({ type: 'WMO_GROUP', fileDataID: groupFileDataID, file: groupFile });
					groupManifest.push({ fileDataID: groupFileDataID, file: path.relative(out, groupFile) });
				}
			}

			manifest.addProperty('groups', groupManifest);
		}

		// Doodad sets.
		const doodadSets = this.wmo.doodadSets;
		for (let i = 0, n = doodadSets.length; i < n; i++) {
			const set = doodadSets[i];
			const count = set.doodadCount;
			log.write('Exporting WMO doodad set %s with %d doodads...', set.name, count);

			helper.setCurrentTaskName('Doodad set ' + set.name);
			helper.setCurrentTaskMax(count);

			for (let i = 0; i < count; i++) {
				// Abort if the export has been cancelled.
				if (helper.isCancelled())
					return;

				helper.setCurrentTaskValue(i);

				const doodad = this.wmo.doodads[set.firstInstanceIndex + i];
				let fileDataID = 0;
				let fileName;
	
				if (this.wmo.fileDataIDs) {
					// Retail, use fileDataID and lookup the filename.
					fileDataID = this.wmo.fileDataIDs[doodad.offset];
					fileName = listfile.getByID(fileDataID);
				} else {
					// Classic, use fileName and lookup the fileDataID.
					fileName = this.wmo.doodadNames[doodad.offset];
					fileDataID = listfile.getByFilename(fileName) || 0;
				}
	
				if (fileDataID > 0) {
					try {
						if (fileName === undefined) {
							// Handle unknown files.
							fileName = listfile.formatUnknownFile(fileDataID, '.m2');
						}

						let m2Path;
						if (core.config.enableSharedChildren)
							m2Path = ExportHelper.getExportPath(fileName);
						else
							m2Path = ExportHelper.replaceFile(out, fileName);

						// Only export doodads that are not already exported.
						if (!doodadCache.has(fileDataID)) {
							
							const data = await casc.getFile(fileDataID);
							const modelMagic = data.readUInt32LE();
							data.seek(0);
							if (modelMagic == constants.MAGIC.MD21) {
								const m2Export = new M2Exporter(data, undefined, fileDataID);
								await m2Export.exportRaw(m2Path, helper);
							} else if (modelMagic == constants.MAGIC.M3DT) {
								const m3Export = new M3Exporter(data, undefined, fileDataID);
								await m3Export.exportRaw(m2Path, helper);
							}

							// Abort if the export has been cancelled.
							if (helper.isCancelled())
								return;

							doodadCache.add(fileDataID);
						}
					} catch (e) {
						recorder.warn('Failed to load doodad %d for %s: %s', fileDataID, set.name, e.message);
					}
				}
			}
		}

		await manifest.write();
	}

	/**
	 * Clear the WMO exporting cache. This needs to be called before every export: files
	 * in the cache are not written again, but those of an earlier export may be gone.
	 */
	static clearCache() {
		doodadCache.clear();
	}
}

module.exports = WMOExporter;