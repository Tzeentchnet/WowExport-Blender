/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const path = require('path');
const core = require('../core');
const constants = require('../constants');
const db2 = require('../casc/db2');
const listfile = require('../casc/listfile');
const ExportHelper = require('../casc/export-helper');
const WDTLoader = require('../3D/loaders/WDTLoader');
const ADTExporter = require('../3D/exporters/ADTExporter');
const WMOExporter = require('../3D/exporters/WMOExporter');
const { get_maps, get_tile_game_objects } = require('../db/caches/DBMaps');
const ApiError = require('./api-error');
const { get_page_params } = require('./params');
const { search, suggest, get_page, format_float } = require('./search');
const { get_game } = require('./game');
const { FOLDER_PARAM, OVERWRITE_PARAM, MODEL_OPTIONS, MODEL_EXPORT_PARAMS, get_options_param, export_items, get_export_options } = require('./export-session');

const { MAP_SIZE, TILE_SIZE } = constants.GAME;

const INSTANCE_TYPES = ['world', 'dungeon', 'raid', 'battleground', 'arena', 'scenario'];

// zones, and maps which belong to none of them. Others are of continents or floors of dungeons.
const ZONE_TYPES = new Set([3, 6]);

// zones have a list of their tiles, which is very long for some.
const MAX_ZONE_TILES = 100;
const MAX_TILES = 100;

// how far around their position other tiles count as nearby for places, in yards.
const PLACE_RADIUS = 100;

// values of the setting exportMapQuality.
const TERRAIN_TEXTURES = new Map([
	['NONE', 0],
	['ALPHA_MAPS', -1],
	['MINIMAP', 512],
	['LOD', -2],
	['BAKED_1K', 1024],
	['BAKED_4K', 4096],
	['BAKED_8K', 8192],
	['BAKED_16K', 16384]
]);

const MAP_FORMATS = ['BLEND', 'OBJ', 'RAW'];
const CONVERTED_FORMATS = ['BLEND', 'OBJ'];

// those which can have other units, another front and another origin than the game.
const PLACED_FORMATS = ['BLEND'];

// which way north is for each front.
const NORTH = { '+X': '-Y', '+Y': '+X', '-Y': '-X' };

const MAP_OPTIONS = {
	buildings: { settings: ['mapsIncludeWMO'], formats: MAP_FORMATS, description: 'Include buildings, caves and other large structures.' },
	building_doodads: { settings: ['mapsIncludeWMOSets'], formats: MAP_FORMATS, description: 'Include the furniture and decoration of buildings.' },
	doodads: { settings: ['mapsIncludeM2'], formats: MAP_FORMATS, description: 'Include trees, rocks, fences and other objects.' },
	game_objects: { settings: ['mapsIncludeGameObjects'], formats: CONVERTED_FORMATS, description: 'Include signposts and other objects which players can interact with. Not for RAW.' },
	foliage: { settings: ['mapsIncludeFoliage'], formats: MAP_FORMATS, description: 'Include grass and other small plants.' },
	liquids: { settings: ['mapsIncludeLiquid'], formats: MAP_FORMATS, description: 'Include water and lava. For OBJ and RAW, these are described in a .json file.' },
	holes: { settings: ['mapsIncludeHoles'], formats: CONVERTED_FORMATS, description: 'Leave out terrain where caves and cellars have their entrance. Not for RAW.' },
	textures: { ...MODEL_OPTIONS.textures, formats: MAP_FORMATS, description: 'Include textures of buildings and objects.' },
	alpha: MODEL_OPTIONS.alpha,
	collision: { ...MODEL_OPTIONS.collision, formats: CONVERTED_FORMATS, description: 'Include collision of buildings and objects, which is in a hidden collection of BLEND files.' },
	related_files: { ...MODEL_OPTIONS.related_files, description: 'Include the files which buildings and objects consist of, such as their textures and skeletons, if the format is RAW.' }
};

const MAP_PARAM = { type: ['string', 'integer'], description: 'Directory of a map, such as azeroth, its ID, or its name if there is only one with this name. See search_maps.' };

let loaded_game = null;

/** @type {Map<number, object>} */
const maps = new Map();
let zones = [];
let places = [];

// tiles of maps that were used before.
const map_files = new Map();

const get_tile_name = index => Math.floor(index / MAP_SIZE) + '_' + (index % MAP_SIZE);

/**
 * Get where a position is on the grid of tiles. The files of tiles are named after this.
 * @param {number} x - Increases towards the north
 * @param {number} y - Increases towards the west
 * @returns {[number, number]}
 */
const get_tile_position = (x, y) => [MAP_SIZE / 2 - y / TILE_SIZE, MAP_SIZE / 2 - x / TILE_SIZE];

/**
 * Get the position in the middle of a tile, at the height that the game starts to count from.
 * @param {string} name
 * @returns {number[]}
 */
const get_tile_center = (name) => {
	const [row, column] = name.split('_').map(Number);
	return [(MAP_SIZE / 2 - column - 0.5) * TILE_SIZE, (MAP_SIZE / 2 - row - 0.5) * TILE_SIZE, 0];
};

/**
 * Get the position on a map which becomes the origin of files.
 * @param {string|number[]} origin - "world", "tile" or a position
 * @param {string|undefined} tile - Name of the first tile
 * @returns {number[]|undefined} undefined to leave everything where it is on the map
 */
const get_origin = (origin, tile) => {
	if (Array.isArray(origin))
		return [origin[0], origin[1], origin[2] ?? 0];

	const name = origin.trim().toLowerCase();
	if (name !== 'world' && name !== 'tile')
		throw new ApiError('INVALID', 'origin has to be world, tile or a position such as [-9460, 62, 56].');

	return name === 'tile' && tile !== undefined ? get_tile_center(tile) : undefined;
};

/**
 * Get zones along with the area that is shown on their map in the game.
 * @returns {Promise<object[]>}
 */
const get_zones = async () => {
	const ui_maps = await db2.UiMap.getAllRows();
	const areas = new Map();

	for (const { UiMapID, MapID, WMOGroupID, Region } of (await db2.UiMapAssignment.getAllRows()).values()) {
		const ui_map = ui_maps.get(UiMapID);

		// others are for special purposes, such as choosing a flight path.
		if (!ui_map?.Name_lang || ui_map.System !== 0 || !ZONE_TYPES.has(ui_map.Type) || WMOGroupID !== 0 || !maps.has(MapID))
			continue;

		const [min_x, min_y, , max_x, max_y] = Region;
		const key = UiMapID + ':' + MapID;
		const area = areas.get(key);

		if (area === undefined) {
			areas.set(key, { name: ui_map.Name_lang, map: maps.get(MapID), min: [min_x, min_y], max: [max_x, max_y] });
		} else {
			area.min = [Math.min(area.min[0], min_x), Math.min(area.min[1], min_y)];
			area.max = [Math.max(area.max[0], max_x), Math.max(area.max[1], max_y)];
		}
	}

	return [...areas.values()];
};

/**
 * Get what is marked on the maps of zones, such as towns.
 * @returns {Promise<object[]>}
 */
const get_places = async () => {
	const result = new Map();
	for (const { Name_lang, ContinentID, Pos } of (await db2.AreaPOI.getAllRows()).values()) {
		if (!Name_lang || !maps.has(ContinentID))
			continue;

		// many are listed several times, for example for each faction that can own them.
		const key = [Name_lang, ContinentID, ...get_tile_position(Pos[0], Pos[1]).map(Math.floor)].join('\n');
		if (!result.has(key))
			result.set(key, { name: Name_lang, map: maps.get(ContinentID), position: Pos });
	}

	return [...result.values()];
};

/**
 * Load the data tables which are needed for maps.
 * @param {{ on_progress: function }} context
 */
const load_data = async (context) => {
	const game = get_game();
	if (loaded_game === game)
		return;

	context.on_progress({ message: 'Loading maps...' });

	for (const map of await get_maps()) {
		const directory = map.directory.toLowerCase();
		const file_data_id = listfile.getByFilename('world/maps/' + directory + '/' + directory + '.wdt');

		// some are only a name, without any files that belong to it.
		if (game.fileExists(file_data_id))
			maps.set(map.id, { ...map, directory, file_data_id });
	}

	zones = await get_zones();
	places = await get_places();
	loaded_game = game;
};

/**
 * Find a map.
 * @param {string|number} reference - ID, directory or name
 * @returns {object}
 */
const find_map = (reference) => {
	const map = maps.get(Number(reference));
	if (map !== undefined && String(reference).trim() !== '')
		return map;

	const name = String(reference).trim().toLowerCase();
	const all_maps = [...maps.values()];

	const by_directory = all_maps.find(map => map.directory === name);
	if (by_directory !== undefined)
		return by_directory;

	const matches = all_maps.filter(map => map.name.toLowerCase() === name);
	if (matches.length > 1)
		throw new ApiError('AMBIGUOUS', 'There are several maps named ' + reference + ', use the directory of one of them.', { maps: get_page(matches, { limit: 20 }, describe_map_entry) });

	if (matches.length === 0) {
		const suggestions = typeof reference === 'number' ? [] : suggest(new Set(all_maps.flatMap(map => [map.name, map.directory])), name);
		throw new ApiError('NOT_FOUND', 'There is no map ' + reference + '. Zones and towns are parts of a map, which search_maps can find.', suggestions.length > 0 ? { suggestions } : {});
	}

	return matches[0];
};

/**
 * Read which tiles a map has.
 * @param {object} map
 * @returns {Promise<{ tiles: number[], building?: object }>}
 */
const read_map = async (map) => {
	if (map_files.has(map.id))
		return map_files.get(map.id);

	const wdt = new WDTLoader(await get_game().getFile(map.file_data_id));
	wdt.load();

	const tiles = [];
	for (let index = 0; index < constants.GAME.MAP_SIZE_SQ; index++) {
		// other tiles only have water, without a file of their own.
		if ((wdt.tiles?.[index] & 1) === 1)
			tiles.push(index);
	}

	const result = { tiles };

	const { worldModel, worldModelPlacement } = wdt;
	const building_id = worldModel ? listfile.getByFilename(worldModel) : worldModelPlacement?.id;
	if (building_id > 0)
		result.building = { file: listfile.getByIDOrUnknown(building_id, '.wmo'), file_data_id: building_id, doodad_set: worldModelPlacement?.doodadSetIndex ?? 0 };

	map_files.set(map.id, result);
	return result;
};

const describe_map_entry = (map) => ({
	name: map.name,
	map: map.directory,
	id: map.id,
	kind: INSTANCE_TYPES[map.instance_type] ?? 'other',
	expansion: constants.EXPANSIONS.find(expansion => expansion.id === map.expansion_id)?.name
});

/**
 * Get the tiles of a map which are at least partly inside of an area.
 * @param {object} map
 * @param {number[]} min - Position
 * @param {number[]} max - Position
 * @returns {Promise<number[]>}
 */
const get_tiles_in_area = async (map, min, max) => {
	const [first_row, first_column] = get_tile_position(max[0], max[1]);
	const [last_row, last_column] = get_tile_position(min[0], min[1]);

	const { tiles } = await read_map(map);
	return tiles.filter(index => {
		const row = Math.floor(index / MAP_SIZE);
		const column = index % MAP_SIZE;
		return row + 1 > first_row && row < last_row && column + 1 > first_column && column < last_column;
	});
};

const describe_zone = async ({ name, map, min, max }) => ({
	type: 'zone',
	name,
	map: map.directory,
	tiles: get_page(await get_tiles_in_area(map, min, max), { limit: MAX_ZONE_TILES }, get_tile_name)
});

const describe_place = async ({ name, map, position }) => {
	const [x, y] = position;
	const tile = get_tile_position(x, y).map(Math.floor).join('_');
	const names = (await get_tiles_in_area(map, [x - PLACE_RADIUS, y - PLACE_RADIUS], [x + PLACE_RADIUS, y + PLACE_RADIUS])).map(get_tile_name);

	return {
		type: 'place',
		name,
		map: map.directory,
		tile: names.includes(tile) ? tile : undefined,
		nearby_tiles: names.filter(name => name !== tile),
		position: position.map(format_float)
	};
};

const search_maps = {
	title: 'Search maps',
	description: 'Find maps, zones and places by name, along with their tiles. A map is an entire continent, dungeon or battleground. It is divided into square tiles of 533 yards, which are named like 32_48. The first number increases towards the east, the second one towards the south. Zones such as Elwynn Forest have all tiles of the area that their map in the game shows, which includes parts of zones next to it. Places are towns and other points of interest such as Goldshire, which can continue on the nearby tiles that are listed.',
	params: {
		type: 'object',
		properties: {
			query: { type: 'string', minLength: 1, description: 'Words which all have to be in the name, such as "goldshire" or "elwynn forest".' },
			type: { type: 'string', enum: ['map', 'zone', 'place'], description: 'Only find these.' },
			...get_page_params(20, 200)
		},
		required: ['query']
	},

	run: async (params, context) => {
		await load_data(context);

		const entries = [
			...[...maps.values()].map(map => ({ type: 'map', name: map.name, text: map.name + ' ' + map.directory, map })),
			...zones.map(zone => ({ type: 'zone', name: zone.name, text: zone.name, zone })),
			...places.map(place => ({ type: 'place', name: place.name, text: place.name, place }))
		].filter(entry => params.type === undefined || entry.type === params.type);

		const { total, items } = get_page(search(entries, params.query, entry => entry.text, entry => entry.name), params);

		const results = [];
		for (const { type, map, zone, place } of items) {
			if (type === 'map')
				results.push({ type, ...describe_map_entry(map) });
			else
				results.push(type === 'zone' ? await describe_zone(zone) : await describe_place(place));
		}

		return { total, results };
	}
};

const describe_map = {
	title: 'Describe a map',
	description: 'Get details about a map: which tiles of terrain it has, for export_map_tiles. Many dungeons are a single building instead, which can be exported with export_models, using its file and doodad_set.',
	params: {
		type: 'object',
		properties: {
			map: MAP_PARAM,
			...get_page_params(1000, constants.GAME.MAP_SIZE_SQ)
		},
		required: ['map']
	},

	run: async (params, context) => {
		await load_data(context);

		const map = find_map(params.map);
		const { tiles, building } = await read_map(map);
		return { ...describe_map_entry(map), tiles: get_page(tiles, params, get_tile_name), building };
	}
};

const export_map_tiles = {
	title: 'Export tiles of a map',
	changes: 'files',
	description: 'Export tiles of a map to files, with the terrain, buildings, plants and everything else on it. A tile usually takes 5 to 30 seconds, but over a minute in recent maps, and can be more than 100 MB, so only export those that are needed. Each one is reported separately, so check which of them are ok and whether there are warnings. The tiles fit together if several are imported.',
	params: {
		type: 'object',
		properties: {
			map: MAP_PARAM,
			tiles: {
				type: 'array',
				minItems: 1,
				maxItems: MAX_TILES,
				items: { type: 'string', minLength: 1 },
				description: 'Names of the tiles, such as 32_48. See search_maps and describe_map.'
			},
			format: {
				type: 'string',
				enum: MAP_FORMATS,
				description: 'BLEND has everything in one file for each tile, and requires Blender 5.0 or newer. OBJ has the terrain, with a .csv file for where to place the other models. RAW are the files of the game.'
			},
			terrain_textures: {
				type: 'string',
				enum: [...TERRAIN_TEXTURES.keys()],
				description: 'ALPHA_MAPS looks the best, and like the game, but only works in Blender. BAKED are images of the terrain in the given size, which work everywhere. MINIMAP is a small image that also shows buildings. LOD is what the game shows in the distance. The setting of the user if left out. Not for RAW, which always has the original textures.'
			},
			units: { ...MODEL_EXPORT_PARAMS.units, description: 'Units of BLEND files. The others always have those of the game, which are yards. The setting of the user if left out.' },
			front: { ...MODEL_EXPORT_PARAMS.front, description: 'Turns BLEND files the same way as models which are exported with this front, so that they fit. The game has +X, where north is at -Y in Blender. With +Y it is at +X, and with -Y at -X. The setting of the user if left out.' },
			origin: {
				type: ['string', 'array'],
				items: { type: 'number' },
				minItems: 2,
				maxItems: 3,
				default: 'world',
				description: 'What is at the origin of BLEND files. "world" leaves everything where it is on the map, which can be thousands of yards away. "tile" is the middle of the first tile. A position such as [-9460, 62] or [-9460, 62, 56] is one of the game, like those of search_maps. Heights only change with the last one. All tiles of a call have the same origin. The result has it as a position, which makes further tiles fit if it is used for them.'
			},
			folder: FOLDER_PARAM,
			overwrite: OVERWRITE_PARAM,
			options: get_options_param(MAP_OPTIONS)
		},
		required: ['map', 'tiles', 'format']
	},

	run: async (params, context) => {
		await load_data(context);

		const { format } = params;
		if (format === 'RAW' && params.terrain_textures !== undefined)
			throw new ApiError('INVALID', 'terrain_textures cannot be used for RAW, which always has the original textures.');

		const map = find_map(params.map);
		const { tiles, building } = await read_map(map);
		if (tiles.length === 0)
			throw new ApiError('INVALID', map.name + ' has no terrain.' + (building ? ' It is a building, which can be exported with export_models.' : ''), building ? { building } : {});

		const quality = format === 'RAW' ? 0 : TERRAIN_TEXTURES.get(params.terrain_textures) ?? core.view.config.exportMapQuality;
		if (quality > 0 && typeof document === 'undefined')
			throw new ApiError('GPU_REQUIRED', 'Baked textures and minimaps can only be exported inside of the application.');

		const names = new Set(tiles.map(get_tile_name));
		const wanted = [...new Set(params.tiles.map(tile => tile.trim()))];

		const asked_origin = get_origin(params.origin, wanted.find(tile => names.has(tile)));
		const origin = PLACED_FORMATS.includes(format) ? asked_origin : undefined;

		// shared by all tiles, as they often have the same buildings.
		WMOExporter.clearCache();

		try {
			const report = await export_items(params, wanted, tile => ({ tile }), context, async (tile, session) => {
				if (!names.has(tile))
					throw new ApiError('NOT_FOUND', map.name + ' has no tile ' + tile + '. Tiles are named like ' + names.values().next().value + ', see describe_map.');

				const [row, column] = tile.split('_').map(Number);
				const adt = new ADTExporter(map.id, map.directory, row * MAP_SIZE + column);

				const base = path.join('maps', map.directory, format === 'RAW' ? map.directory + '_' + tile : 'adt_' + tile);
				const out = session.claim(base + { BLEND: '.blend', OBJ: '.obj', RAW: '.adt' }[format]);

				const game_objects = format !== 'RAW' && core.config.mapsIncludeGameObjects
					? await get_tile_game_objects(map.id, adt.tileX, adt.tileY)
					: undefined;

				if (origin !== undefined)
					adt.setOrigin(origin);

				if (format === 'BLEND')
					await session.blend.export(out, '.obj', session.helper, staged => adt.export(path.dirname(staged), quality, game_objects, session.helper), origin);
				else
					await adt.export(path.dirname(out), quality, game_objects, session.helper);

				if (!session.helper.isCancelled())
					await session.export_paths?.writeLine('ADT_' + format + ':' + out);
			}, {
				available_options: MAP_OPTIONS,

				// this also decides what the exporter writes.
				settings: { exportMapFormat: format }
			});

			const terrain_textures = [...TERRAIN_TEXTURES].find(([, value]) => value === quality)?.[0];
			const { units, front, options, ignored_options = [] } = get_export_options(params, MAP_OPTIONS, PLACED_FORMATS);
			if (asked_origin !== origin)
				ignored_options.push('origin');

			return {
				map: map.directory,
				...report,
				terrain_textures: format === 'RAW' ? undefined : terrain_textures,
				units,
				front,
				north: format === 'BLEND' ? NORTH[front] : undefined,
				origin: origin ?? [0, 0, 0],
				options,
				ignored_options: ignored_options.length > 0 ? ignored_options : undefined
			};
		} finally {
			ADTExporter.clearCache();
		}
	}
};

module.exports = { operations: { search_maps, describe_map, export_map_tiles } };
