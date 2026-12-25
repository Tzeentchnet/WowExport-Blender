/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const util = require('util');
const db2 = require('../../casc/db2');
const listfile = require('../../casc/listfile');
const constants = require('../../constants');

const { TILE_SIZE, MAP_OFFSET } = constants.GAME;

// rows of GameObjects by the map that they are on.
let game_objects = null;

/**
 * Get all maps which have files. Their .wdt files can be read by name afterwards.
 * @returns {Promise<Array<{ id: number, name: string, directory: string, expansion_id: number, instance_type: number }>>}
 */
const get_maps = async () => {
	const maps = [];
	for (const [id, entry] of await db2.Map.getAllRows()) {
		const wdt_path = util.format('world/maps/%s/%s.wdt', entry.Directory, entry.Directory);

		if (entry.WdtFileDataID) {
			if (!listfile.existsByID(entry.WdtFileDataID))
				listfile.addEntry(entry.WdtFileDataID, wdt_path);
		} else if (!listfile.getByFilename(wdt_path)) {
			continue;
		}

		maps.push({ id, name: entry.MapName_lang, directory: entry.Directory, expansion_id: entry.ExpansionID, instance_type: entry.InstanceType });
	}

	return maps;
};

const load_game_objects = async () => {
	const objects = new Map();
	for (const row of (await db2.GameObjects.getAllRows()).values()) {
		const display = await db2.GameObjectDisplayInfo.getRow(row.DisplayID);
		if (display === null)
			continue;

		row.FileDataID = display.FileDataID;

		if (objects.has(row.OwnerID))
			objects.get(row.OwnerID).add(row);
		else
			objects.set(row.OwnerID, new Set([row]));
	}

	return objects;
};

/**
 * Get the game objects on a tile of a map, such as signposts and chests.
 * @param {number} map_id
 * @param {number} tile_x - ADTExporter.tileX
 * @param {number} tile_y - ADTExporter.tileY
 * @returns {Promise<Set<object>>}
 */
const get_tile_game_objects = async (map_id, tile_x, tile_y) => {
	game_objects ??= await load_game_objects();

	const start_x = MAP_OFFSET - (tile_x * TILE_SIZE) - TILE_SIZE;
	const start_y = MAP_OFFSET - (tile_y * TILE_SIZE) - TILE_SIZE;
	const end_x = start_x + TILE_SIZE;
	const end_y = start_y + TILE_SIZE;

	const result = new Set();
	for (const object of game_objects.get(map_id) ?? []) {
		const [x, y] = object.Pos;
		if (x > start_x && x < end_x && y > start_y && y < end_y)
			result.add(object);
	}

	return result;
};

module.exports = { get_maps, get_tile_game_objects };
