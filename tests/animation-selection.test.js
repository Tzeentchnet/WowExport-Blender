/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { require_source } = require('./headless');

const AnimationSelection = require_source('3D/AnimationSelection');
const recorder = require_source('export-recorder');

const STAND = 0, DEATH = 1, WALK = 4, RUN = 5;
const EMBEDDED = 0x20, ALIAS = 0x40;

const get_animation = (id, variationIndex = 0, extra = {}) => ({ id, variationIndex, duration: 1000 + id, flags: EMBEDDED, aliasNext: 0, ...extra });
const get_track = (...values) => ({ globalSeq: 0xFFFF, interpolation: 1, timestamps: values.map(value => value === null ? [] : [0]), values: values.map(value => value === null ? [] : [value]) });

/**
 * Choose animations, along with the warnings about it.
 * @param {object[]} animations
 * @param {...string|object} wanted
 * @returns {Promise<{ selection: AnimationSelection, warnings: string[] }>}
 */
const select = (animations, ...wanted) => recorder.record(record => {
	const selection = new AnimationSelection(animations, wanted.map(entry => typeof entry === 'string' ? { name: entry } : entry));
	return { selection, warnings: record.warnings };
});

const get_indices = ({ selection }) => selection.chosen.map(({ index }) => index);

test('animations are found by the name that they have in Blender', async () => {
	const animations = [get_animation(DEATH), get_animation(STAND, 1), get_animation(STAND), get_animation(RUN)];
	assert.deepEqual(animations.map(AnimationSelection.get_animation_name), ['Death', 'Stand_1', 'Stand', 'Run']);

	assert.deepEqual(get_indices(await select(animations, 'Run', 'Stand', 'Stand_1')), [3, 2, 1]);
	assert.deepEqual(get_indices(await select(animations, 'run ')), [3]);

	// a few models only have the others.
	const others = await select([get_animation(STAND, 2), get_animation(STAND, 1)], 'Stand', 'Stand_1');
	assert.deepEqual(get_indices(others), [1]);
	assert.deepEqual(others.warnings, []);
});

test('names which a model does not have are a warning', async () => {
	const result = await select([get_animation(STAND), get_animation(WALK), get_animation(RUN)], 'Walking', 'Run', 'Zzz');
	assert.deepEqual(get_indices(result), [2]);
	assert.equal(result.warnings.length, 2);
	assert.match(result.warnings[0], /no animation Walking, but it has Walk/);
	assert.match(result.warnings[1], /no animation Zzz\.$/);
});

test('only what is needed for the chosen animations is loaded', async () => {
	const parent = [get_animation(DEATH), get_animation(STAND), get_animation(WALK), get_animation(RUN)];
	const { selection } = await select(parent, 'Run');
	assert.deepEqual([...selection.required], [0, 1, 3]);

	// the skeleton of a race, which replaces some of those that it is based on.
	const child = [get_animation(WALK), get_animation(DEATH, 1), get_animation(RUN), get_animation(STAND)];
	assert.deepEqual([...selection.get_required_of(parent, child)], [0, 2, 3]);
});

test('a model is reduced to the chosen animations', async () => {
	const animations = [get_animation(STAND), get_animation(DEATH), get_animation(WALK), get_animation(RUN, 0, { flags: ALIAS, aliasNext: 2 })];
	const loop = { ...get_track([9, 9, 9]), globalSeq: 0 };
	const bones = [
		{ translation: get_track([0, 0, 0], [1, 0, 0], [4, 0, 0], null), rotation: get_track(), scale: get_track([2, 2, 2]) },
		{ translation: loop, rotation: get_track(), scale: get_track() }
	];

	const events = animations.map(({ id }) => [{ id: '$FSD', time: id }]);
	const model = { animations, bones, events, surface_model: { animations, get_source: index => ({ index }) } };
	const copy = structuredClone({ animations, bones, events });

	const { selection } = await select(animations, { name: 'Run', as: 'sprint' }, 'Death');
	const result = selection.apply(model);

	// Run stands for Walk, which would be the same animation twice if all of them are included.
	assert.deepEqual(result.animations.map(({ id, duration, export_name }) => [id, duration, export_name]), [[RUN, 1005, 'sprint'], [DEATH, 1001, undefined]]);
	assert.deepEqual(result.bones[0].translation.values, [[[4, 0, 0]], [[1, 0, 0]]]);
	assert.deepEqual(result.events.map(([{ time }]) => time), [WALK, DEATH]);
	assert.deepEqual([0, 1].map(index => result.surface_model.get_source(index).index), [2, 1]);

	// without Stand, the size of bones and what surfaces look like still come from it.
	assert.deepEqual(result.bones.map(({ scale }) => scale.default_value), [[2, 2, 2], [1, 1, 1]]);
	assert.equal(result.surface_model.still_source.index, 0);

	assert.equal(result.bones[1].translation, loop);
	assert.deepEqual({ animations, bones, events }, copy);
});
