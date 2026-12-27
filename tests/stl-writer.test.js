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

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wow_export_stl_'));
after(() => fs.rmSync(directory, { recursive: true, force: true }));

start(directory);

const STLWriter = require_source('3D/writers/STLWriter');

/** Like loaders do for positions of the game. */
const to_y_up = positions => positions.flatMap(([x, y, z]) => [x, z, -y]);

const read_triangles = (file) => {
	const data = fs.readFileSync(file);
	const read_vector = offset => [0, 4, 8].map(axis => data.readFloatLE(offset + axis) + 0);
	return Array.from({ length: data.readUInt32LE(80) }, (_, index) => [0, 12, 24, 36].map(offset => read_vector(84 + index * 50 + offset)));
};

test('STL files are not mirrored', async () => {
	const positions = [[0, 0, 0], [2, 0, 0], [0, 3, 0], [0, 0, 4]];

	for (const normals of [undefined, [[0, 0, 1], [0, 0, 1], [0, 0, 1], [1, 0, 0]]]) {
		const writer = new STLWriter(path.join(directory, 'model.stl'));
		writer.setVertArray(to_y_up(positions));
		if (normals)
			writer.setNormalArray(to_y_up(normals));

		// seen from above, these are counterclockwise.
		writer.addMesh('Ground', [0, 1, 2]);
		await writer.write();

		assert.deepEqual(read_triangles(writer.out), [[[0, 0, 1], positions[0], positions[1], positions[2]]]);
	}
});

test('STL files have both sides of what is worn in the right place', async () => {
	const writer = new STLWriter(path.join(directory, 'worn.stl'));
	writer.setVertArray(to_y_up([[0, 0, 0], [1, 0, 0], [0, 1, 0]]));
	writer.addMesh('Body', [0, 1, 2]);
	writer.appendGeometry(to_y_up([[0, 5, 0], [1, 5, 0], [0, 6, 0]]), []);
	writer.addMesh('Shield', [0, 1, 2]);
	await writer.write();

	assert.deepEqual(read_triangles(writer.out).map(triangle => triangle[1]), [[0, 0, 0], [0, 5, 0]]);
});
