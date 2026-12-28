/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const { require_source, start } = require('./headless');

start(os.tmpdir());

const { get_chunk_at, select_unique_objects, select_area } = require_source('3D/exporters/TileSelection');

const TILE_SIZE = 1600 / 3;
const CHUNK_SIZE = TILE_SIZE / 16;
const MAP_HALF = TILE_SIZE * 32;

const get_index = (east, south) => east * 64 + south;

/** Positions on tiles are the distance from the north-western corner of the map, with the height in the middle. */
const get_placement = ([x, y], options) => ({ uniqueId: 1, position: [MAP_HALF - y, 50, MAP_HALF - x], ...options });

test('areas have the parts of the terrain which are inside of the radius', () => {
	// Goldshire
	const position = [-9460, 62];
	const area = select_area(position, 1);
	assert.deepEqual([...area].map(([tile, { chunks }]) => [tile, [...chunks]]), [[get_index(31, 49), [11 * 16 + 14]]]);
	assert.deepEqual(get_chunk_at(position), { tile_index: get_index(31, 49), chunk_index: 11 * 16 + 14 });

	const radius = 120;
	const large_area = select_area(position, radius);
	assert.deepEqual([...large_area.keys()].sort(), [get_index(31, 49), get_index(32, 49)]);

	const is_selected = (x, y) => {
		const [east, south] = [(MAP_HALF - y) / CHUNK_SIZE, (MAP_HALF - x) / CHUNK_SIZE].map(Math.floor);
		return large_area.get(get_index(Math.floor(east / 16), Math.floor(south / 16)))?.chunks.has(south % 16 * 16 + east % 16) ?? false;
	};

	for (let angle = 0; angle < Math.PI * 2; angle += 0.01) {
		const get_point = distance => [position[0] + Math.cos(angle) * distance, position[1] + Math.sin(angle) * distance];
		assert.ok(is_selected(...get_point(radius - 0.01)));
		assert.ok(!is_selected(...get_point(radius + CHUNK_SIZE * 1.5)));
	}
});

test('areas end at the edge of the map', () => {
	const area = select_area([MAP_HALF - 10, MAP_HALF - 10], 100);
	assert.deepEqual([...area.keys()], [0]);
	assert.equal(select_area([MAP_HALF * 3, 0], 100).size, 0);
});

test('areas have what stands on their terrain, and buildings which reach into them', () => {
	const position = [-9460, 62];
	const { has_object } = select_area(position, 50).values().next().value;

	const near = [position[0] + 45, position[1]];
	const far = [position[0] + 200, position[1]];
	assert.ok(has_object(get_placement(near)));
	assert.ok(!has_object(get_placement(far)));

	// rows of the table for game objects have the position in the game.
	assert.ok(has_object({ Pos: [...near, 50] }));
	assert.ok(!has_object({ Pos: [...far, 50] }));

	const get_building = (size) => {
		const building = get_placement(far);
		return { ...building, lowerBounds: building.position.map(value => value - size), upperBounds: building.position.map(value => value + size) };
	};

	assert.ok(has_object(get_building(160)));
	assert.ok(!has_object(get_building(140)));
});

test('objects are only part of one tile', async () => {
	const get_position = (east, south) => [(east + 0.5) * TILE_SIZE, 0, (south + 0.5) * TILE_SIZE];
	const get_tile = (east, south, models, worldModels = []) => ({ tileIndex: get_index(east, south), tileID: east + '_' + south, loadObjects: async () => ({ models, worldModels }) });

	const tree = { uniqueId: 1, position: get_position(31, 40) };
	const house = { uniqueId: 2, position: get_position(32, 40) };
	const bridge = { uniqueId: 3, position: get_position(33, 40) };
	const forgotten = { uniqueId: 4, position: get_position(32, 40) };

	const first = get_tile(31, 40, [tree, forgotten], [house, bridge]);
	const second = get_tile(32, 40, [tree], [house, bridge]);
	const broken = { ...get_tile(33, 40, []), loadObjects: async () => { throw new Error('missing'); } };

	const selections = await select_unique_objects([first, second, broken]);
	const get_ids = tile => [tree, house, bridge, forgotten].filter(selections.get(tile).has_object).map(object => object.uniqueId);

	// the bridge is on a tile that can not be read, and the last one is not listed by its tile.
	assert.deepEqual(get_ids(first), [1, 3, 4]);
	assert.deepEqual(get_ids(second), [2]);
	assert.ok(selections.get(second).has_object({ ID: 5, Pos: [0, 0, 0] }));

	// the order of tiles makes no difference for objects which are on one of them.
	const reversed = await select_unique_objects([second, first]);
	assert.ok(reversed.get(first).has_object(tree) && !reversed.get(second).has_object(tree));
});
