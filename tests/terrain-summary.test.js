/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { require_source } = require('./headless');

const TerrainSummary = require_source('3D/TerrainSummary');

const VERTICES = 145;
const ALPHA_SIZE = 64 * 64;
const [GRASS, DIRT, ROAD] = [100, 200, 300];

const get_chunk = height => ({ position: [0, 0, height], vertices: new Array(VERTICES).fill(0) });
const get_alpha = value => new Array(ALPHA_SIZE).fill(value);
const get_layers = (...ids) => ids.map(textureId => ({ textureId }));

/** A liquid that covers all cells of a chunk by default. */
const get_liquid = (liquidType, level, options) => ({
	liquidType, xOffset: 0, yOffset: 0, width: 8, height: 8, bitmap: [], vertexData: {}, minHeightLevel: level, maxHeightLevel: level, ...options
});

/** Terrain of which only the first chunks have anything. */
const get_tile = (chunks) => ({
	root: { chunks: chunks.map(({ height = 0 }) => get_chunk(height)), liquidChunks: chunks.map(({ liquids = [] }) => ({ instances: liquids })) },
	tex: { diffuseTextureFileDataIDs: [GRASS, DIRT, ROAD], texChunks: chunks.map(({ layers = get_layers(0), alphaLayers }) => ({ layers, alphaLayers })) }
});

const summarize = (chunks, selection) => {
	const summary = new TerrainSummary();
	const { root, tex } = get_tile(chunks);
	summary.add(root, tex, selection);
	return summary;
};

const assert_coverage = (actual, expected) => {
	assert.deepEqual(actual.map(({ id }) => id), expected.map(([id]) => id));
	for (const [i, { coverage }] of actual.entries())
		assert.ok(Math.abs(coverage - expected[i][1]) < 1e-9, coverage + ' instead of ' + expected[i][1]);
};

test('textures cover what the layers above them leave', () => {
	const road = [...get_alpha(255).slice(0, ALPHA_SIZE / 4), ...get_alpha(0).slice(0, ALPHA_SIZE * 3 / 4)];
	const summary = summarize([
		{ layers: get_layers(0, 2), alphaLayers: [get_alpha(255), road] },
		{ layers: get_layers(1, 0), alphaLayers: [get_alpha(255), get_alpha(51)] },

		// chunks with a single layer have no alpha maps.
		{ layers: get_layers(1) }
	]);

	assert_coverage(summary.get_textures(), [[DIRT, 1.8 / 3], [GRASS, 0.95 / 3], [ROAD, 0.25 / 3]]);
});

test('layers which add up to more than everything share it', () => {
	const summary = summarize([{ layers: get_layers(0, 1, 2), alphaLayers: [get_alpha(255), get_alpha(255), get_alpha(85)] }]);
	assert_coverage(summary.get_textures(), [[DIRT, 0.75], [ROAD, 0.25], [GRASS, 0]]);
});

test('liquids only count where they are above the ground', () => {
	const summary = summarize([
		{ height: 10, liquids: [get_liquid(2, 0)] },
		{ height: -10, liquids: [get_liquid(2, 0)] },

		// 4 by 2 cells, of which only the first six are filled.
		{ height: -10, liquids: [get_liquid(5, 0, { xOffset: 3, yOffset: 6, width: 4, height: 2, bitmap: [0b00111111] })] },

		// heights are at the corners of cells. This one has a slope, and a second liquid above half of it.
		{ height: 0, liquids: [
			get_liquid(2, 0, { vertexData: { height: Array.from({ length: 81 }, (_, i) => Math.floor(i / 9) - 2) } }),
			get_liquid(5, 20, { height: 4 })
		] }
	]);

	assert_coverage(summary.get_liquids(), [[2, (64 + 32) / 256], [5, (6 + 32) / 256]]);
});

test('only the chosen part of a tile counts', () => {
	const chunks = [{ height: 5, layers: get_layers(0) }, { height: 50, layers: get_layers(1), liquids: [get_liquid(2, 60)] }, { height: -20, layers: get_layers(2) }];
	const summary = summarize(chunks, new Set([0, 1]));
	assert.deepEqual([summary.min_height, summary.max_height], [5, 50]);
	assert_coverage(summary.get_textures(), [[GRASS, 0.5], [DIRT, 0.5]]);
	assert_coverage(summary.get_liquids(), [[2, 0.5]]);

	// several tiles can be added to the same one.
	const { root, tex } = get_tile(chunks);
	summary.add(root, tex, new Set([2]));
	assert.equal(summary.min_height, -20);
	assert_coverage(summary.get_textures(), [[GRASS, 1 / 3], [DIRT, 1 / 3], [ROAD, 1 / 3]]);
});
