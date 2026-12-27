/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const { after, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { require_source, start } = require('./headless');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wow_export_simple_'));
after(() => fs.rmSync(directory, { recursive: true, force: true }));

const core = start(directory);
const recorder = require_source('export-recorder');
const GLTFWriter = require_source('3D/writers/GLTFWriter');
const { split_layers } = require_source('3D/SimpleMaterials');

const OPAQUE = 0, ALPHA_KEY = 1, ALPHA = 2, ADD = 4;

// shaders with a texture and its alpha, and with a reflection on top of the first or below the second.
const MOD = 0x10, OPAQUE_WITH_ENV = 0x8001;

const get_state = (images, extra) => ({ blend: OPAQUE, flags: 0, shader: 0, textureCount: images.length, images, ...extra });

/**
 * Export a model in which each mesh is a triangle of its own.
 * @param {Array<{ state: object, surface?: object }>} meshes
 * @param {object[]} [tracks] - Of their surfaces
 * @returns {Promise<{ root: object, left_out: object, see_through: object, warnings: string[] }>}
 */
const export_model = (meshes, tracks = []) => recorder.record(async record => {
	const writer = new GLTFWriter(path.join(directory, 'model'), 'model');
	const get_values = values => meshes.flatMap(() => values);

	writer.setVerticesArray(meshes.flatMap((_, i) => [i, 0, 0, i + 1, 0, 0, i, 1, 0]));
	writer.setNormalArray(get_values([0, 0, 1, 0, 0, 1, 0, 0, 1]));
	writer.addUVArray(get_values([0, 0, 1, 0, 0, 1]));
	writer.addUVArray(get_values([1, 1, 0, 1, 1, 0]));
	writer.setTextureMap(new Map(['skin', 'glow', 'armor'].map((name, i) => [i + 1, { matName: 'mat_' + name, matPathRelative: name + '.png' }])));
	writer.setSurfaceTracks(tracks);

	for (const [i, { state, surface = {} }] of meshes.entries())
		writer.addMesh('mesh' + i, [0, 1, 2].map(vertex => i * 3 + vertex), ['mat_skin', 'mat_glow', 'mat_armor'][state.images[0]], state, surface);

	await core.with_config({ exportSimpleMaterials: true }, () => writer.write(true, 'gltf'));
	return { root: JSON.parse(fs.readFileSync(path.join(directory, 'model.gltf'), 'utf8')), left_out: record.left_out, see_through: record.see_through, warnings: record.warnings };
});

const get_material = (root, index) => root.materials[root.meshes[index].primitives[0].material];

test('surfaces have a single texture and UV map', async () => {
	const { root, left_out, see_through } = await export_model([{ state: get_state([2, 1], { shader: OPAQUE_WITH_ENV }) }, { state: get_state([0]) }]);

	assert.deepEqual(root.meshes.map(mesh => Object.keys(mesh.primitives[0].attributes).sort()), Array(2).fill(['NORMAL', 'POSITION', 'TEXCOORD_0']));
	assert.deepEqual(root.images.map(image => image.uri), ['skin.png', 'armor.png']);
	assert.equal(root.images[root.textures[get_material(root, 0).pbrMetallicRoughness.baseColorTexture.index].source].uri, 'armor.png');
	assert.deepEqual(left_out, { uv_maps: 1, material_layers: 1 });
	assert.deepEqual(see_through, { blended: new Set(), cut_out: new Set() });
	assert.ok(root.meshes.every(mesh => mesh.extras?.wow_export === undefined));
});

test('effects and what is not visible are left out, along with their vertices', async () => {
	const tracks = [{ value: 0 }, { value: 0, animations: [{ times: [0, 1], values: [0, 1] }] }];
	const { root, left_out, warnings } = await export_model([
		{ state: get_state([1], { blend: ADD }), surface: { alphaMode: 'BLEND' } },
		{ state: get_state([0]) },
		{ state: get_state([0], { opacity: [0] }) },
		{ state: get_state([0], { opacity: [1] }) }
	], tracks);

	assert.deepEqual(root.nodes.filter(node => node.mesh !== undefined).map(node => node.name), ['model_mesh1']);
	assert.deepEqual(left_out, { effect_triangles: 1, hidden_triangles: 2, uv_maps: 1 });
	assert.deepEqual(warnings, []);

	const { count, min, max } = root.accessors[root.meshes[0].primitives[0].attributes.POSITION];
	assert.deepEqual([count, min[0], max[0]], [3, 1, 2]);
});

test('models which are nothing but an effect have a warning', async () => {
	const { root, left_out, warnings } = await export_model([{ state: get_state([1], { blend: ADD }), surface: { alphaMode: 'BLEND' } }]);
	assert.equal(root.meshes, undefined);
	assert.deepEqual(left_out, { effect_triangles: 1 });
	assert.match(warnings[0], /effect/);
});

test('surfaces keep their color, and how visible they are', async () => {
	const pulse = { value: 0.2, loop: { times: [0, 1], values: [0.2, 0.5] } };
	const { root, left_out, see_through } = await export_model([
		{ state: get_state([0], { tint: 0 }) },
		{ state: get_state([0], { opacity: [1] }) },
		{ state: get_state([0], { shader: MOD, blend: ALPHA }), surface: { alphaMode: 'BLEND', doubleSided: true } },
		{ state: get_state([0], { shader: MOD, blend: ALPHA_KEY, opacity: [1] }), surface: { alphaMode: 'MASK', alphaCutoff: 0.5 } }
	], [{ value: [1, 0.5, 0] }, pulse]);

	const materials = [0, 1, 2, 3].map(index => get_material(root, index));
	const [tint, fade] = materials.map(material => material.pbrMetallicRoughness.baseColorFactor);
	assert.ok(Math.abs(tint[1] - 0.2140) < 1e-3, 'colors of glTF files are linear');
	assert.deepEqual([tint[0], tint[2], tint[3]], [1, 0, 1]);
	assert.deepEqual(fade, [1, 1, 1, 0.5]);

	assert.deepEqual(materials.map(({ alphaMode, alphaCutoff, doubleSided }) => [alphaMode, alphaCutoff, doubleSided]), [[undefined, undefined, undefined], ['BLEND', undefined, undefined], ['BLEND', undefined, true], ['MASK', 0.5, undefined]]);
	assert.equal(left_out.material_animations, 1);

	const [, faded, blended, cut_out] = materials.map(({ name }) => name);
	assert.deepEqual(see_through, { blended: new Set([faded, blended]), cut_out: new Set([cut_out]) });
});

test('triangles of buildings have the layer which covers most of them', () => {
	const FIRST = [0, 0, 255, 0], SECOND = [0, 255, 0, 0], NONE = [0, 0, 0, 0];
	const colors = [FIRST, FIRST, SECOND, SECOND, NONE, NONE].flat();
	const triangles = [0, 1, 2, 1, 2, 3, 3, 4, 5];

	assert.deepEqual([...split_layers(triangles, colors, [true, true, true, true])], [[0, [0, 1, 2]], [1, [1, 2, 3]], [3, [3, 4, 5]]]);
	assert.deepEqual([...split_layers(triangles, colors, [true, true, true, false])], [[0, [0, 1, 2]], [1, [1, 2, 3, 3, 4, 5]]]);
});
