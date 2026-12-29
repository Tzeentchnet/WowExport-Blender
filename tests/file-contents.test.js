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

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wow_export_contents_'));
after(() => fs.rmSync(directory, { recursive: true, force: true }));

start(directory);

const recorder = require_source('export-recorder');
const BonePose = require_source('3D/BonePose');
const JSONWriter = require_source('3D/writers/JSONWriter');
const OBJWriter = require_source('3D/writers/OBJWriter');
const STLWriter = require_source('3D/writers/STLWriter');

// the last vertex is not part of any triangle. Y points up.
const VERTICES = [0, 0, 0, 2, 0, 0, 0, 3, 0, 0, 0, 4, 99, 99, 99];

const write = async (Writer, name) => {
	const writer = new Writer(path.join(directory, name));
	writer.setVertArray(VERTICES);
	writer.addMesh('Ground', [0, 1, 2, 0, 2, 3], 'mat_ground');
	writer.addMesh('Wall', [0, 1, 3], 'mat_wall');
	writer.addMesh('Roof', [1, 2, 3], 'mat_ground');
	writer.appendGeometry([0, 10, 0, 1, 10, 0, 0, 11, 0], [], []);
	writer.addMesh('Shield', [0, 1, 2]);
	return await recorder.record(async record => {
		await writer.write();
		return record.contents.get(path.normalize(writer.out));
	});
};

test('files have the triangles that are in them, with Z pointing up', async () => {
	const bounds = { min: [0, -4, 0], max: [2, 0, 11] };
	assert.deepEqual(await write(OBJWriter, 'model.obj'), { triangles: 5, materials: 2, bounds });
	assert.deepEqual(await write(STLWriter, 'model.stl'), { triangles: 5, bounds });
});

test('files without any triangles take no space', async () => {
	const writer = new OBJWriter(path.join(directory, 'empty.obj'));
	writer.addMesh('Empty', []);
	const contents = await recorder.record(async record => {
		await writer.write();
		return [...record.contents.values()];
	});

	assert.deepEqual(contents, [{ triangles: 0, materials: 0, bounds: undefined }]);
});

test('OBJ files leave out vertices which nothing uses', async () => {
	const writer = new OBJWriter(path.join(directory, 'unused.obj'));
	writer.setVertArray(new Float32Array([9, 9, 9, 0, 0, 0, 8, 8, 8, 1, 0, 0, 0, 1, 0.1]));
	writer.setNormalArray(new Float32Array([9, 9, 9, 0, 0, 1, 8, 8, 8, 0, 1, 0, 1, 0, 0]));
	writer.addUVArray(new Float32Array([9, 9, 0, 0, 8, 8, 1, 0, 0, 0.5]));
	writer.addMesh('Wall', new Uint32Array([4, 1, 3]), 'mat_wall');
	await writer.write();

	assert.deepEqual([...writer.getVertexIndices()], [1, 3, 4]);
	assert.deepEqual(fs.readFileSync(writer.out, 'utf8').trim().split('\n').slice(2), [
		'v 0 0 0', 'v 1 0 0', 'v 0 1 0.10000000149011612',
		'vn 0 0 1', 'vn 0 1 0', 'vn 1 0 0',
		'vt 0 0', 'vt 1 0', 'vt 0 0.5',
		'g Wall', 's 1', 'usemtl mat_wall', 'f 3/3/3 1/1/1 2/2/2'
	]);
});

test('JSON files are the same as if they were written at once', async () => {
	const data = {
		fileType: 'wmo', nothing: undefined, none: null, size: 2n ** 60n, text: 'two\nlines "quoted"', empty: {}, list: [], unset: { a: undefined },
		groups: [{ name: 'a', colors: [[1, 2], [3]], liquid: undefined, info: { deep: { deeper: [{ x: 1 }, [], {}] } } }, undefined, 5, [[[[1]]]]],
		date: new Date(0), buffer: Buffer.from([1, 2])
	};

	const writer = new JSONWriter(path.join(directory, 'model.json'));
	for (const [name, value] of Object.entries(data))
		writer.addProperty(name, value);

	await writer.write();
	const expected = JSON.stringify(data, (key, value) => typeof value === 'bigint' ? value.toString() : value, '\t') + '\n';
	assert.equal(fs.readFileSync(writer.out, 'utf8'), expected);

	// arrays with a type are only a smaller way to store the same numbers.
	writer.data = { groups: [{ colors: [new Uint8Array([1, 2]), new Uint8Array([3])] }] };
	await writer.write();
	assert.deepEqual(JSON.parse(fs.readFileSync(writer.out, 'utf8')), { groups: [{ colors: [[1, 2], [3]] }] });
});

test('nothing is counted if nobody asked for it', () => {
	recorder.add_contents('model.obj', () => assert.fail());
});

test('bones move everything that belongs to them', () => {
	const turn = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
	const bones = [
		{ pivot: [1, 0, 0], parentBone: -1, pose: { rotation: turn } },
		{ pivot: [2, 0, 0], parentBone: 0, pose: { translation: [0, 5, 0], scale: [2, 1, 1] } },
		{ pivot: [2, 0, 0], parentBone: 1, pose: {} }
	];
	const pose = new BonePose(bones, bone => bone.pose);
	const assert_position = (actual, expected) => actual.forEach((value, axis) => assert.ok(Math.abs(value - expected[axis]) < 1e-9, actual + ' instead of ' + expected));

	assert_position(pose.get_position(0, [3, 0, 7]), [1, 2, 7]);

	// first twice as far from its own pivot and up, and then around that of the other bone.
	assert_position(pose.get_position(1, [3, 0, 0]), [-4, 3, 0]);
	assert_position(pose.get_position(2, [3, 0, 0]), [-4, 3, 0]);
});
