/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const path = require('path');
const recorder = require('../export-recorder');
const staging = require('../staging');
const ShaderMapper = require('./ShaderMapper');
const { WMOPixelShader } = require('./WMOShaderMapper');

// Surfaces which other software understands, each with a single texture and UV map. What they can not have
// is left out. The Blender extension does the same for .blend files, see its simple.py.

// Blend modes of models after this one are for effects, which add light to what is behind them or multiply it.
const LAST_SOLID_BLEND_MODE = 2;

// The same for buildings, which number them in another way.
const EFFECT_BLEND_MODES = new Set([3, 4, 5, 10, 13]);

// Pixel shaders of buildings with reflections, glows or layers.
const SHADERS_WITH_EXTRAS = new Set([
	WMOPixelShader.MapObjEnv,
	WMOPixelShader.MapObjEnvMetal,
	WMOPixelShader.MapObjTwoLayerEnvMetal,
	WMOPixelShader.MapObjDiffuseEmissive,
	WMOPixelShader.MapObjEnvMetalEmissive,
	WMOPixelShader.MapObjTwoLayerDiffuseEmissive,
	WMOPixelShader.MapObjDFShader
]);

// Some shaders of buildings are opaque in any mode, which their surface already takes into account.
const is_effect = ({ renderState, wmoState, surface }) => renderState
	? renderState.blend > LAST_SOLID_BLEND_MODE
	: wmoState !== undefined && EFFECT_BLEND_MODES.has(wmoState.blend) && surface?.alphaMode === 'BLEND';

// Colors of the game apply to textures as they are stored, those of glTF are linear.
const get_linear = value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;

/**
 * Get how visible a surface is without animations. Those which pulse are as visible as they get.
 * @param {object|undefined} state
 * @param {object[]} tracks - See SurfaceTracks.
 * @returns {number}
 */
const get_opacity = (state, tracks) => (state?.opacity ?? []).reduce((opacity, index) => {
	const { value, loop } = tracks[index];
	return opacity * (loop ? Math.max(...loop.values) : value);
}, 1);

const is_animated = (state, tracks) => {
	const used = [state.tint, state.glow, ...(state.opacity ?? []), ...(state.fades ?? [])];
	return used.some(index => tracks[index]?.animations || tracks[index]?.loop) ||
		(state.transforms ?? []).some(transform => Object.values(transform ?? {}).some(track => track?.timestamps.some(times => times.length > 1)));
};

/**
 * Get the first texture of a surface which is not a reflection.
 * @param {{ shader: number, textureCount: number, images: number[] }} state
 * @returns {number} index of its image, -1 if it does not have one
 */
const get_image = ({ shader, textureCount, images }) => {
	const slots = (ShaderMapper.getVertexShader(textureCount, shader) ?? '').split('_').filter(slot => slot !== 'Diffuse' && slot !== 'EdgeFade');
	return images[Math.max(slots.slice(0, images.length).findIndex(slot => slot !== 'Env'), 0)] ?? -1;
};

const has_alpha = ({ shader, textureCount }) => {
	const name = ShaderMapper.getPixelShader(textureCount, shader) ?? 'Combiners_Mod';
	return /^Combiners_(Mod|Guild)/.test(name) && name !== 'Combiners_Guild_Opaque';
};

/**
 * Get the material of a surface of a model.
 * @param {object} mesh - See ModelWriter.addMesh().
 * @param {object[]} tracks
 * @param {string[]} material_names - Of the images.
 * @returns {{ matName: string, surface: object }}
 */
const simplify_model_mesh = ({ matName, surface = {}, renderState }, tracks, material_names) => {
	const { alphaMode, alphaCutoff, ...others } = surface;
	const opacity = get_opacity(renderState, tracks);
	const tint = tracks[renderState.tint]?.value ?? [1, 1, 1];

	const result = { ...others };
	const is_key = alphaMode === 'MASK' && has_alpha(renderState);
	if (is_key)
		Object.assign(result, { alphaMode, alphaCutoff });
	else if (opacity < 1 || (alphaMode === 'BLEND' && has_alpha(renderState)))
		result.alphaMode = 'BLEND';

	// anything can be faded in the game, but not what is cut out of its texture elsewhere.
	const color = [...tint.map(get_linear), is_key ? 1 : opacity];
	if (color.some(value => value !== 1))
		result.color = color;

	return { matName: material_names[get_image(renderState)] ?? matName, surface: result };
};

/**
 * Remove vertices which are not used by any of the meshes. Without the effects of a model, they would
 * still count towards its size in most software.
 * @param {object[]} meshes
 * @param {Array<{ values: ArrayLike<number>, stride: number }>} arrays
 * @returns {ArrayLike<number>[]} the arrays, in the same order
 */
const remove_unused_vertices = (meshes, arrays) => {
	const count = arrays[0].values.length / arrays[0].stride;
	const used = new Uint8Array(count);
	for (const { triangles } of meshes) {
		for (const index of triangles)
			used[index] = 1;
	}

	// at least one is needed for a valid file.
	if (used.every(value => value === 1) || used.every(value => value === 0))
		return arrays.map(({ values }) => values);

	const indices = new Int32Array(count);
	let next = 0;
	for (let i = 0; i < count; i++) {
		if (used[i])
			indices[i] = next++;
	}

	for (const mesh of meshes)
		mesh.triangles = Array.from(mesh.triangles, index => indices[index]);

	return arrays.map(({ values, stride }) => Array.from(values).filter((_, i) => used[Math.floor(i / stride)] === 1));
};

/**
 * Reduce the materials of a model to what glTF has a place for.
 * @param {ModelWriter} writer
 */
const simplify = (writer) => {
	const { surface_tracks: tracks } = writer;
	const textures = [...writer.textures];
	const material_names = textures.map(([, { matName }]) => matName);

	const left_out = { effect_triangles: 0, hidden_triangles: 0, uv_maps: 0, vertex_colors: 0 };
	const layered = new Set();
	const animated = new Set();

	const simplify_meshes = meshes => meshes.filter(mesh => {
		const is_hidden = get_opacity(mesh.renderState, tracks) === 0;
		if (!is_effect(mesh) && !is_hidden)
			return true;

		left_out[is_effect(mesh) ? 'effect_triangles' : 'hidden_triangles'] += mesh.triangles.length / 3;
		return false;
	}).map(mesh => {
		const { renderState, wmoState, name, triangles } = mesh;
		const result = { name, triangles, matName: mesh.matName, surface: mesh.surface };
		if (renderState) {
			Object.assign(result, simplify_model_mesh(mesh, tracks, material_names));

			if (renderState.textureCount > 1 || renderState.layers)
				layered.add(result.matName);

			if (is_animated(renderState, tracks))
				animated.add(result.matName);
		} else if (wmoState && SHADERS_WITH_EXTRAS.has(wmoState.shader)) {
			layered.add([wmoState.shader, ...wmoState.images].join());
		}

		return result;
	});

	const count_uv_maps = (meshes, uvs) => left_out.uv_maps += meshes.length > 0 ? Math.max(uvs.filter(uv => uv?.length > 0).length - 1, 0) : 0;
	const has_meshes = writer.meshes.length > 0;

	writer.meshes = simplify_meshes(writer.meshes);
	count_uv_maps(writer.meshes, writer.uvs);
	left_out.vertex_colors += [writer.glow_strength, writer.baked_light].filter(values => values).length;
	Object.assign(writer, { glow_strength: null, baked_light: null, surface_tracks: [] });

	const get_arrays = (source, uv) => [
		{ values: source.vertices, stride: 3 }, { values: source.normals, stride: 3 }, { values: uv ?? [], stride: 2 },
		{ values: source.boneIndices ?? [], stride: 4 }, { values: source.boneWeights ?? [], stride: 4 }
	];

	const [vertices, normals, uv, boneIndices, boneWeights] = remove_unused_vertices(writer.meshes, get_arrays(writer, writer.uvs[0]));
	Object.assign(writer, { vertices, normals, uvs: writer.uvs.length > 0 ? [uv] : [], boneIndices, boneWeights });

	writer.equipment_models = writer.equipment_models.map(equip => {
		const meshes = simplify_meshes(equip.meshes);
		count_uv_maps(meshes, [equip.uv, equip.uv2]);

		const [vertices, normals, uv, boneIndices, boneWeights] = remove_unused_vertices(meshes, get_arrays(equip, equip.uv));
		return { ...equip, meshes, vertices, normals, uv, uv2: undefined, boneIndices: equip.boneIndices && boneIndices, boneWeights: equip.boneWeights && boneWeights };
	}).filter(equip => equip.meshes.length > 0);

	// images which nothing needs anymore would only make the file larger.
	const names = new Set([...writer.meshes, ...writer.equipment_models.flatMap(equip => equip.meshes)].map(mesh => mesh.matName));
	const emitter_images = new Set(writer.emitters.flatMap(emitter => emitter.info.images));
	const kept = [...textures.keys()].filter(i => names.has(material_names[i]) || emitter_images.has(i));
	writer.textures = new Map(kept.map(i => textures[i]));
	writer.emitters = writer.emitters.map(emitter => ({ ...emitter, info: { ...emitter.info, images: emitter.info.images.map(i => kept.indexOf(i)) } }));

	// maps have many of these, which is nothing to worry about.
	if (has_meshes && writer.meshes.length === 0 && writer.equipment_models.length === 0 && !staging.contains(writer.out))
		recorder.warn('Everything in this model is an effect, so nothing is left of it with simple materials.');

	recorder.leave_out(path.basename(writer.out), { ...left_out, material_layers: layered.size, material_animations: animated.size });
};

/**
 * Split triangles of a building by which of its four layers covers most of them.
 * @param {number[]} triangles
 * @param {ArrayLike<number>} colors - BGRA for each vertex, with how much it has of the first three layers.
 * @param {boolean[]} has_layer - Whether there is a texture for each of the layers.
 * @returns {Map<number, number[]>} by layer
 */
const split_layers = (triangles, colors, has_layer) => {
	const layers = new Map();
	for (let i = 0; i < triangles.length; i += 3) {
		const weights = [0, 0, 0, 0];
		const triangle = triangles.slice(i, i + 3);
		for (const index of triangle) {
			const [third, second, first] = [0, 1, 2].map(channel => colors[index * 4 + channel]);
			for (const [layer, weight] of [first, second, third, Math.max(255 - first - second - third, 0)].entries())
				weights[layer] += has_layer[layer] ? weight : -1;
		}

		const strongest = weights.indexOf(Math.max(...weights));
		if (!layers.has(strongest))
			layers.set(strongest, []);

		layers.get(strongest).push(...triangle);
	}

	return new Map([...layers].sort(([a], [b]) => a - b));
};

module.exports = { simplify, split_layers };
