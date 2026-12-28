/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { require_source } = require('./headless');

const assert_close = (actual, expected, tolerance = 1e-5) => {
	assert.equal(actual.length, expected.length);
	assert.ok(actual.every((value, i) => Math.abs(value - expected[i]) <= tolerance), actual + ' is not ' + expected);
};

test('tilted buildings take the space that the game has for them', () => {
	const { get_placement, get_placement_matrix, mat4_from_quat_trs } = require_source('3D/Transforms');

	// two bridges and a tower, with the bounds from their own files and those from the files of map tiles.
	const buildings = [
		{ box: [[-71.3477, -107.8577, -25.6549], [45.1630, 107.8576, 34.1682]], position: [15587.4053, 17.8273, 26724.7344], rotation: [15.5, 307, 14.5], lower: [15483.3604, -44.1996, 26594.1074], upper: [15708.5596, 94.7941, 26839.7988] },
		{ box: [[-17.7982, -19.0124, -20.1745], [17.9312, 19.0124, 46.1652]], position: [20092.3477, 1573.78, 11885.8965], rotation: [22.8038, 346.8870, -13.4995], lower: [20067.3418, 1544.6553, 11858.9248], upper: [20121.0137, 1626.1505, 11923.9033] },
		{ box: [[-13.1079, -7.9455, -0.3574], [9.4965, 7.8983, 7.1363]], position: [21069.2168, -59.9179, 22639.4453], rotation: [-18.0884, 51.5, -24.2041], lower: [21054.1504, -67.3757, 22623.1309], upper: [21081.7930, -47.6855, 22650.2832] }
	];

	for (const { box, position, rotation, lower, upper } of buildings) {
		const matrix = get_placement_matrix(position, rotation, 1024);
		const corners = Array.from({ length: 8 }, (_, i) => {
			const [x, y, z] = [0, 1, 2].map(axis => box[i >> axis & 1][axis]);
			return [0, 1, 2].map(axis => matrix[axis] * x + matrix[axis + 4] * z - matrix[axis + 8] * y + matrix[axis + 12]);
		});

		const get_limits = pick => [0, 1, 2].map(axis => pick(...corners.map(corner => corner[axis])));
		const from_corner = ([x, y, z]) => [17066.666 - x, y, 17066.666 - z];
		const [low, high] = [from_corner(upper), from_corner(lower)];
		assert_close(get_limits(Math.min), [low[0], lower[1], low[2]], 0.02);
		assert_close(get_limits(Math.max), [high[0], upper[1], high[2]], 0.02);

		const placement = get_placement(position, rotation, 2048);
		const placed = new Float32Array(16);
		mat4_from_quat_trs(placed, placement.translation, placement.rotation, Array(3).fill(placement.scale));
		assert_close(placed, get_placement_matrix(position, rotation, 2048));
	}
});
