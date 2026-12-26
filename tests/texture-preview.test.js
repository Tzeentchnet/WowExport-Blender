/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { require_source } = require('./headless');

const { generateUVLayerDataURL } = require_source('ui/uv-drawer');

test('UV lines are drawn on the part of the texture which the model uses', t => {
	const points = [];
	const draw = (x, y) => points.push([x, y]);
	const canvas = {
		getContext: () => ({ beginPath() {}, moveTo: draw, lineTo: draw, stroke() {} }),
		toDataURL: () => 'data:' + canvas.width + 'x' + canvas.height
	};

	globalThis.document = { createElement: () => canvas };
	t.after(() => delete globalThis.document);

	// the origin of both is in the top left corner, so this is close to the top
	const uv = [0, 0.125, 0.5, 0.125, 0.5, 0.25];
	assert.equal(generateUVLayerDataURL(uv, 256, 128, [0, 1, 2]), 'data:256x128');
	assert.deepEqual(points, [[0, 16], [128, 16], [128, 32], [0, 16]]);
});
