/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const constants = require('../../constants');
const log = require('../../log');

const { MAP_SIZE, TILE_SIZE } = constants.GAME;

const MAP_HALF = MAP_SIZE / 2 * TILE_SIZE;

/** Terrain can only be divided into these. */
const CHUNKS_PER_TILE = 16;
const CHUNK_SIZE = TILE_SIZE / CHUNKS_PER_TILE;

/**
 * What to export of a map tile, if this is not everything.
 * @typedef {object} TileSelection
 * @property {Set<number>} [chunks] - Indexes of the parts of its terrain
 * @property {function(object): boolean} has_object - For a building or doodad of ADTLoader, or a row of GameObjects.db2
 */

/**
 * Get where an object is, as the distance from the north-western corner of the map.
 * @param {object} object - See TileSelection.has_object
 * @returns {[number, number]} towards the east and the south
 */
const get_corner_distance = ({ position, Pos }) => position ? [position[0], position[2]] : [MAP_HALF - Pos[1], MAP_HALF - Pos[0]];

const get_tile_index = object => {
	const [east, south] = get_corner_distance(object).map(distance => Math.floor(distance / TILE_SIZE));
	return east * MAP_SIZE + south;
};

/**
 * Select objects so that each of them is only in the file of one tile, as those at the edge of a tile are
 * also listed by the tiles next to it. They are part of the tile they stand on. The first tile that lists
 * them has those which stand on a tile that is not exported, or that does not list them.
 * @param {ADTExporter[]} tiles
 * @param {ExportHelper} [helper] - Shows the progress. If this is cancelled, the result is not complete.
 * @returns {Promise<Map<ADTExporter, TileSelection>>}
 */
const select_unique_objects = async (tiles, helper) => {
	const owners = new Map();

	helper?.setCurrentTaskName('Objects of tiles');
	helper?.setCurrentTaskMax(tiles.length);

	for (const [i, tile] of tiles.entries()) {
		if (helper?.isCancelled())
			break;

		helper?.setCurrentTaskValue(i);

		let objects;
		try {
			const { models = [], worldModels = [] } = await tile.loadObjects();
			objects = [...models, ...worldModels];
		} catch (e) {
			// exporting it fails as well, which is reported then.
			log.write('Failed to read objects of tile %s: %s', tile.tileID, e.message);
			continue;
		}

		// the IDs are unique on the entire map, and the same in each tile.
		for (const object of objects) {
			if (!owners.has(object.uniqueId) || get_tile_index(object) === tile.tileIndex)
				owners.set(object.uniqueId, tile);
		}
	}

	helper?.clearCurrentTask();

	// game objects have a tile already, which is the one they are on.
	return new Map(tiles.map(tile => [tile, { has_object: ({ uniqueId }) => uniqueId === undefined || owners.get(uniqueId) === tile }]));
};

/**
 * Get which part of the terrain is at a position on a map.
 * @param {number[]} position - In the game, where X increases towards the north and Y towards the west
 * @returns {{ tile_index: number, chunk_index: number }}
 */
const get_chunk_at = ([x, y]) => {
	const [east, south] = [MAP_HALF - y, MAP_HALF - x].map(distance => Math.floor(distance / CHUNK_SIZE));
	return {
		tile_index: Math.floor(east / CHUNKS_PER_TILE) * MAP_SIZE + Math.floor(south / CHUNKS_PER_TILE),
		chunk_index: south % CHUNKS_PER_TILE * CHUNKS_PER_TILE + east % CHUNKS_PER_TILE
	};
};

/**
 * Select everything around a position on a map: the parts of the terrain which are at least partly inside of the
 * radius, what stands on them, and buildings which reach into it, as these can be as large as a city.
 * @param {number[]} position - In the game, where X increases towards the north and Y towards the west
 * @param {number} radius - In yards
 * @returns {Map<number, TileSelection>} by index of the tile
 */
const select_area = ([x, y], radius) => {
	const [center_east, center_south] = [MAP_HALF - y, MAP_HALF - x];
	const get_distance = (min_east, min_south, max_east, max_south) => Math.hypot(
		Math.max(min_east - center_east, center_east - max_east, 0),
		Math.max(min_south - center_south, center_south - max_south, 0)
	);

	const count = MAP_SIZE * CHUNKS_PER_TILE;
	const get_range = center => [Math.max(Math.floor((center - radius) / CHUNK_SIZE), 0), Math.min(Math.floor((center + radius) / CHUNK_SIZE), count - 1)];
	const [first_east, last_east] = get_range(center_east);
	const [first_south, last_south] = get_range(center_south);

	const selected = new Set();
	const has_object = (object) => {
		const [east, south] = get_corner_distance(object).map(distance => Math.floor(distance / CHUNK_SIZE));
		if (selected.has(east * count + south))
			return true;

		const { lowerBounds, upperBounds } = object;
		return lowerBounds !== undefined && get_distance(lowerBounds[0], lowerBounds[2], upperBounds[0], upperBounds[2]) <= radius;
	};

	const tiles = new Map();
	for (let east = first_east; east <= last_east; east++) {
		for (let south = first_south; south <= last_south; south++) {
			if (get_distance(east * CHUNK_SIZE, south * CHUNK_SIZE, (east + 1) * CHUNK_SIZE, (south + 1) * CHUNK_SIZE) > radius)
				continue;

			const tile_index = Math.floor(east / CHUNKS_PER_TILE) * MAP_SIZE + Math.floor(south / CHUNKS_PER_TILE);
			if (!tiles.has(tile_index))
				tiles.set(tile_index, { chunks: new Set(), has_object });

			selected.add(east * count + south);
			tiles.get(tile_index).chunks.add(south % CHUNKS_PER_TILE * CHUNKS_PER_TILE + east % CHUNKS_PER_TILE);
		}
	}

	return tiles;
};

module.exports = { get_chunk_at, select_unique_objects, select_area };
