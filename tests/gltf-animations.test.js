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

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wow_export_gltf_'));
after(() => fs.rmSync(directory, { recursive: true, force: true }));

const core = start(directory);
core.view.config.modelsExportAnimations = true;

const GLTFWriter = require_source('3D/writers/GLTFWriter');

const get_track = (timestamps = [], values = []) => ({ globalSeq: 0xFFFF, interpolation: 1, timestamps, values });
const get_animation = id => ({ id, variationIndex: 0, duration: 1000, movespeed: 0, blendTimeIn: 0, blendTimeOut: 0, flags: 0x20 });

/**
 * Export a model with one bone.
 * @param {string} name
 * @param {Array<Array<Array<number>>>} positions - Of the bone, for each keyframe of each animation
 * @param {Array<object>} surfaces
 * @param {string[]} names - To give the animations
 */
const export_model = async (name, positions, surfaces = [], names = []) => {
	const writer = new GLTFWriter(path.join(directory, name), name);
	const translation = get_track(positions.map(list => list.map((_, i) => i * 1000)), positions);
	writer.setBonesArray([{ boneID: -1, flags: 0, parentBone: -1, boneNameCRC: 0, pivot: [0, 0, 0], translation, rotation: get_track(), scale: get_track() }]);
	writer.setVerticesArray([0, 0, 0, 1, 0, 0, 0, 1, 0]);
	writer.setNormalArray([0, 0, 1, 0, 0, 1, 0, 0, 1]);
	writer.setBoneIndexArray(Array(12).fill(0));
	writer.setBoneWeightArray(Array(3).fill([255, 0, 0, 0]).flat());
	writer.setAnimations(positions.map((_, i) => ({ ...get_animation(i), export_name: names[i] })));
	writer.setAnimationEvents(positions.map(() => []));
	writer.setSurfaceTracks(surfaces);
	writer.addMesh('mesh', [0, 1, 2], '');
	await writer.write(true, 'gltf');

	return JSON.parse(fs.readFileSync(path.join(directory, name + '.gltf'), 'utf8'));
};

const MOVING = [[0, 0, 0], [0, 1, 0]];
const get_id = ({ name }) => Number(name.match(/ID (\d+)/)[1]);

test('animations without keyframes are left out', async () => {
	const root = await export_model('some', [[], MOVING, [], MOVING]);
	assert.deepEqual(root.animations.map(get_id), [1, 3]);
	assert.ok(root.animations.every(({ channels, samplers }) => channels.length === 1 && samplers.length === 1));
});

test('animations can have a name of their own, and then say what they are', async () => {
	const root = await export_model('names', [MOVING, MOVING], [], ['idle']);
	assert.deepEqual(root.animations.map(({ name }) => name), ['idle', 'Death (ID 1 variation 0)']);
	assert.deepEqual(root.animations.map(({ extras }) => [extras.wow_export.id, extras.wow_export.variation]), [[0, 0], [undefined, undefined]]);
});

test('empty animations are only kept with the option for it in expert mode', async () => {
	const count = async (expertMode, modelsExportEmptyAnimations) => {
		const root = await core.with_config({ expertMode, modelsExportEmptyAnimations }, () => export_model('empty', [[], MOVING, []]));
		return root.animations.length;
	};

	assert.equal(await count(true, true), 3);
	assert.equal(await count(true, false), 1);
	assert.equal(await count(false, true), 1);
});

test('armor without keyframes of its own keeps its bones', async () => {
	const root = await export_model('armor', [[], [], []]);
	assert.equal(root.animations, undefined);
	assert.equal(root.skins[0].joints.length, 1);
	assert.equal(root.nodes.find(node => node.mesh !== undefined).skin, 0);

	const { JOINTS_0, WEIGHTS_0 } = root.meshes[0].primitives[0].attributes;
	assert.ok(JOINTS_0 !== undefined && WEIGHTS_0 !== undefined);
});

test('animations of surfaces stay in the order of those of bones', async () => {
	const fade = { times: [0, 1], values: [0, 1] };
	const glow = { times: [0], values: [2] };
	const root = await export_model('surfaces', [[], MOVING, [], []], [{ animations: [null, glow, null, fade] }, { value: 0.5 }]);

	// the last one only fades, which the Blender extension needs.
	assert.deepEqual(root.animations.map(get_id), [1, 3]);
	assert.deepEqual(root.extras.wow_export.tracks, [{ animations: [glow, fade] }, { value: 0.5 }]);
});
