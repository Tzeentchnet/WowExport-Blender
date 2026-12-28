/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { require_source } = require('./headless');

const FrameState = require_source('3D/renderers/FrameState');

const create_model = () => ({
	shader: { program: {} },
	model_matrix: new Float32Array(16),
	bone_matrices: new Float32Array(32),
	effects: { tints: new Float32Array(4), tex_weights: new Float32Array(1), tex_matrices: new Float32Array(16) },
	textures: new Map([[0, {}]]),
	draw_calls: [{ visible: true }, { visible: false }]
});

const create_building = () => ({
	shader: { program: {} },
	model_matrix: new Float32Array(16),
	textures: new Map([[1234, {}]]),
	groups: [{ visible: true }],
	doodadSets: [null, { visible: true, renderers: [] }],
	m2_renderers: new Map([[5678, create_model()]])
});

test('previews are drawn again after anything about the model has changed', () => {
	const model = create_model(), building = create_building();
	const horns = create_model(), sword = create_model(), belt = create_model();
	const worn = {
		equipment: new Map([[16, { renderers: [{ renderer: sword, attachment_id: 1 }] }]]),
		collections: new Map([[6, { renderers: [belt] }]]),
		skinned: new Map([[1, { renderer: horns }]])
	};

	const state = new FrameState();
	const has_changed = () => {
		state.add_renderer(model);
		state.add_renderer(building);
		state.add_worn_models(worn);
		return state.finish();
	};

	const changes = {
		pose: () => model.bone_matrices[20] = 0.5,
		position: () => model.model_matrix[12] = 1,
		tint: () => model.effects.tints[3] = 0.5,
		'movement of textures': () => model.effects.tex_matrices[12] = 0.1,
		geoset: () => model.draw_calls[1].visible = true,
		skin: () => model.draw_calls = [{ visible: true }, { visible: true }],
		'texture of a variant': () => model.textures.set(0, {}),
		'removed texture': () => model.textures.delete(0),
		variant: () => model.replaceable_textures = [1],
		shader: () => model.shader.program = {},
		'part of a building': () => building.groups[0].visible = false,
		'loaded part of a building': () => building.groups.push({ visible: true }),
		'set of objects': () => building.doodadSets[1].visible = false,
		'loaded set of objects': () => building.doodadSets[0] = { visible: true, renderers: [] },
		'glow of an object': () => building.m2_renderers.get(5678).effects.tex_weights[0] = 1,
		'glow of a weapon': () => sword.effects.tints[0] = 1,
		'weapon in the other hand': () => worn.equipment.get(16).renderers[0].attachment_id = 2,
		'part of a belt': () => belt.draw_calls[0].visible = false,
		'texture of horns': () => horns.textures.set(0, {}),
		'no weapon': () => worn.equipment.clear(),
		'no belt': () => worn.collections.delete(6),
		'no horns': () => worn.skinned.clear()
	};

	assert.equal(has_changed(), true);
	assert.equal(has_changed(), false);

	for (const [name, change] of Object.entries(changes)) {
		change();
		assert.equal(has_changed(), true, name);
		assert.equal(has_changed(), false, name + ' again');
	}
});

test('previews are drawn again after changing the model or clearing the canvas', () => {
	const state = new FrameState();
	const [first, second] = [create_model(), create_model()];
	const has_changed = model => {
		state.add_renderer(model);
		return state.finish();
	};

	assert.deepEqual([undefined, undefined, first, first, second, first, undefined, undefined].map(has_changed), [true, false, true, false, true, true, true, false]);

	state.reset();
	assert.deepEqual([undefined, undefined].map(has_changed), [true, false]);
});
