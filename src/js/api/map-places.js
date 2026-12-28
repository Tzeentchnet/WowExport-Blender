/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// Terrain says which area it belongs to, and buildings have rooms, both of which have names and sounds.
const log = require('../log');
const db2 = require('../casc/db2');
const listfile = require('../casc/listfile');
const DBSounds = require('../db/caches/DBSounds');
const WMOLoader = require('../3D/loaders/WMOLoader');
const ADTExporter = require('../3D/exporters/ADTExporter');
const { get_chunk_at } = require('../3D/exporters/TileSelection');
const { MAX_DEPTH, MapBuilding, get_terrain_height } = require('../3D/MapGround');
const { get_game } = require('./game');
const { get_area } = require('./maps');

const has_sounds = ({ sounds }) => Object.values(sounds).some(uses => uses.length > 0);

// most buildings have rooms without a name or sounds, such as fences. These are only a part of the area they are in.
const is_known = room => room.name !== '' || has_sounds(room) || (room.parent?.is_building && has_sounds(room.parent));

/**
 * Whether terrain is not too far above or below a position.
 * @param {object} chunk - Of ADTLoader
 * @param {number|undefined} height
 * @param {number} radius
 * @returns {boolean}
 */
const is_near = ({ position, vertices }, height, radius) => {
	const heights = vertices.map(vertex => position[2] + vertex);
	return height === undefined || (Math.min(...heights) - radius <= height && Math.max(...heights) + radius >= height);
};

/**
 * Load buildings along with their rooms, without buildings that nothing is known about.
 * @param {object} objects - ADTLoader of a tile
 * @param {object[]} placements - Those of its worldModels to load
 * @param {Map<number, WMOLoader|null>} models - Those which are loaded already, by their file data ID
 * @returns {Promise<Array<{ building: MapBuilding, get_room: function(number): Promise<Place|undefined> }>>}
 */
const load_buildings = async ({ wmoNames, wmoOffsets }, placements, models) => {
	const buildings = [];
	for (const placement of placements) {
		const id = wmoNames ? listfile.getByFilename(wmoNames[wmoOffsets[placement.mwidEntry]]) : placement.mwidEntry;
		if (!models.has(id)) {
			models.set(id, null);
			try {
				const wmo = new WMOLoader(await get_game().getFile(id), id, true);
				await wmo.load();
				models.set(id, wmo);
			} catch (e) {
				// some are encrypted.
				log.write('Failed to read building %d: %s', id, e.message);
			}
		}

		const wmo = models.get(id);
		const rooms = wmo ? DBSounds.get_rooms(wmo.wmoID, placement.nameSet) : new Map();
		if (![...rooms.values()].some(is_known))
			continue;

		const get_room = async (group) => {
			const room = rooms.get((await wmo.getGroup(group)).groupID) ?? rooms.get(DBSounds.WHOLE_BUILDING);
			return room !== undefined && is_known(room) ? { ...room, file: listfile.getByID(id) } : undefined;
		};

		buildings.push({ building: new MapBuilding(placement, wmo), get_room });
	}

	return buildings;
};

/**
 * Find the area, building or room at a position on a map, and those around it. DBSounds has to be loaded.
 * @param {object} map - Of find_map()
 * @param {number[]} position - Only finds buildings at this position if it has a height
 * @param {number} radius
 * @returns {Promise<{ place: Place|undefined, area: Place|undefined, nearby: Place[] }>} area is that of the terrain
 */
const find_places_at = async (map, position, radius) => {
	const [, , height] = position;
	const { tile_index, chunk_index } = get_chunk_at(position);
	const map_area = DBSounds.areas.get((await db2.Map.getRow(map.id))?.AreaTableID);

	const nearby = new Set();
	const buildings = [];
	const models = new Map();
	let area, ground = -Infinity;

	try {
		for (const [adt, { chunks, has_object }] of await get_area(map, position, radius)) {
			const { root } = await adt.loadTerrain();
			for (const index of chunks) {
				const chunk = root.chunks[index];
				if (!chunk?.vertices)
					continue;

				const chunk_area = DBSounds.areas.get(chunk.areaID) ?? map_area;
				if (chunk_area !== undefined && is_near(chunk, height, radius))
					nearby.add(chunk_area);

				if (adt.tileIndex === tile_index && index === chunk_index) {
					area = chunk_area;

					// the position can also be below the terrain, such as in a cave.
					const terrain_height = get_terrain_height(chunk, position);
					if (terrain_height <= height + MAX_DEPTH)
						ground = terrain_height;
				}
			}

			const objects = await adt.loadObjects();
			buildings.push(...await load_buildings(objects, (objects.worldModels ?? []).filter(has_object), models));
		}

		let place = area;
		for (const { building, get_room } of buildings) {
			const floor = height === undefined ? undefined : await building.find_floor(position);
			if (floor !== undefined && floor.height > ground) {
				ground = floor.height;
				place = await get_room(floor.group) ?? area;
			}

			for (const group of building.get_groups_around(position, radius)) {
				const room = await get_room(group);
				if (room !== undefined)
					nearby.add(room);
			}
		}

		nearby.delete(place);
		return { place, area, nearby: [...nearby] };
	} finally {
		ADTExporter.clearCache();
	}
};

module.exports = { find_places_at };
