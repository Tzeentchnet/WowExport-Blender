/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// The game never refers to files of sounds, but to sound kits, which it chooses one of the files from.
// They are referred to as kit:ID here, so that they can be used wherever a file can.
const path = require('path');
const core = require('../core');
const generics = require('../generics');
const db2 = require('../casc/db2');
const listfile = require('../casc/listfile');
const DBSounds = require('../db/caches/DBSounds');
const AnimationSelection = require('../3D/AnimationSelection');
const EventMapper = require('../3D/EventMapper');
const M2Exporter = require('../3D/exporters/M2Exporter');
const sound_exporter = require('../ui/sound-exporter');
const { get_audio_info } = require('../audio-info');
const { measure_loudness } = require('../audio-loudness');
const ApiError = require('./api-error');
const { get_page_params } = require('./params');
const { get_terms, create_word_rank, suggest, find_common_part, get_page, round } = require('./search');
const { get_game } = require('./game');
const { get_base_name, find_file, search_files } = require('./files');
const { get_subfolder, is_valid_name } = require('./export-folders');
const { FOLDER_PARAM, OVERWRITE_PARAM, export_items } = require('./export-session');
const { MODEL_TYPE_M2, MODEL_TYPE_WMO, MODEL_PARAM, read_model, load_wmo } = require('./models');
const creatures = require('./creatures');
const maps = require('./maps');
const pictures = require('./pictures');
const { draw_sound } = require('./sound-pictures');
const { find_places_at } = require('./map-places');

const KIT_PATTERN = /^kit:(\d+)$/i;
const BUILDING_PATTERN = /^building:(\d+)$/i;

// events which have a sound of their own. Those of others, such as wing flaps, depend on the creature.
const SOUND_EVENT_PATTERN = /^\$(DSL|DSO|CSD|GO\d)$/;

// more than half of all files are speech, whose names have this in them.
const SPEECH_PATTERN = /(?<![\p{L}\p{N}])vo_/iu;
const MUSIC_FOLDER = 'sound/music/';

const MAX_LISTED_FILES = 3;
const MAX_LISTED_NAMES = 10;
const MAX_SIMILAR_FILES = 10;
const MAX_DESCRIBED_FILES = 200;
const MAX_EXPORTED_FILES = 500;

const SOUND_PARAM = { type: ['string', 'integer'], minLength: 1, description: 'File name of a sound in the game, such as sound/music/zonemusic/dmf_l70etc01.mp3, or its file data ID, see search_sounds. For all files of a sound from list_sounds, its reference, such as kit:12345.' };

const EXPORTED_SOUND_PARAM = {
	...SOUND_PARAM,
	type: [...SOUND_PARAM.type, 'object'],
	description: 'A sound like for describe_sounds, which has the same folders as in the game. To choose where it goes instead, such as for a game engine: { "sound": "kit:12345", "folder": "gryphon/wing_flap" }.',
	properties: {
		sound: SOUND_PARAM,
		folder: { type: 'string', minLength: 1, description: 'Folder for its files, inside of the one for all sounds.' },
		name: { type: 'string', minLength: 1, description: 'Name for its files, without an extension. If there are several with the same one, they are numbered, such as step_1 and step_2. The name in the game if left out.' }
	},
	required: ['sound']
};

const PLACE_PAGE_PARAMS = get_page_params(25, 500);
const DEFAULT_RADIUS = 100;

const load_data = async (context) => {
	context.on_progress({ message: 'Loading sounds...' });
	await DBSounds.initialize();
};

const get_file_name = file_data_id => listfile.getByID(file_data_id) ?? listfile.formatUnknownFile(file_data_id, '.unk_sound');

// data tables have many files that are not in the game anymore.
const get_existing_files = kit_id => [...new Set(DBSounds.get_files(kit_id))].filter(id => get_game().fileExists(id));

const describe_files = (kit_id) => get_page(get_existing_files(kit_id), { limit: MAX_LISTED_FILES }, id => ({ file: get_file_name(id), file_data_id: id }));

/**
 * Describe how the game plays a sound, without what is the same as for most of them.
 * @param {number} kit_id
 * @param {boolean} [has_position] - Music and background sounds can be heard everywhere at a place
 * @returns {Promise<object>}
 */
const describe_settings = async (kit_id, has_position = true) => {
	const { loops, volume = 1, pitch = 1, pitch_up, pitch_down, min_distance, max_distance } = await DBSounds.get_settings(kit_id) ?? {};
	return {
		loops: loops || undefined,
		volume: volume === 1 ? undefined : round(volume),
		pitch: pitch === 1 ? undefined : round(pitch),
		pitch_variation: pitch_up || pitch_down ? { up: round(pitch_up), down: round(pitch_down) } : undefined,
		...has_position && { min_distance: min_distance ? round(min_distance) : undefined, max_distance: max_distance ? round(max_distance) : undefined }
	};
};

/**
 * Describe what sounds are used for, without those that have no files in this version of the game.
 * @template {SoundUse} T
 * @param {T[]} uses
 * @param {boolean} has_position
 * @param {function(T): object} get_details
 * @returns {Promise<object[]>}
 */
const describe_uses = async (uses, has_position, get_details) => {
	const result = [];
	for (const use of uses) {
		const files = describe_files(use.id);
		if (files.total > 0)
			result.push({ use: use.use, sound: 'kit:' + use.id, ...get_details(use), ...await describe_settings(use.id, has_position), files });
	}

	return result;
};

const is_speech = ({ file_path }) => SPEECH_PATTERN.test(file_path);

/**
 * Search in the names of sounds, with those that have the whole words first and speech last.
 * @param {Array<{ file_path: string, file_data_id: number }>} files
 * @param {{ query: string, limit: number, offset?: number }} params
 * @returns {{ total: number, items: Array<{ file: string, file_data_id: number }> }}
 */
const search_sound_files = (files, params) => {
	const get_word_rank = create_word_rank(files.map(({ file_path }) => file_path));
	return search_files(files, params, (name, text, terms) => get_word_rank(name, text, terms) + (SPEECH_PATTERN.test(text) ? 10 : 0));
};

// the outer folders are for kinds of sounds, such as sound/creature.
const find_part_of_sounds = (name, files) => find_common_part(name, files.map(({ file_path }) => file_path.split('/').slice(2).join('/')));

/**
 * Find sounds for a query without results, as the names of models are often longer than those of their sounds.
 * @param {Array<{ file_path: string, file_data_id: number }>} files
 * @param {{ query: string, limit: number, offset: number }} params
 * @returns {{ query: string, total: number, items: object[] }|undefined}
 */
const find_similar_sounds = (files, params) => {
	const terms = get_terms(params.query).map(term => files.some(({ file_path }) => file_path.toLowerCase().includes(term)) ? term : find_part_of_sounds(term, files));
	if (terms.includes(undefined))
		return undefined;

	const query = terms.join(' ');
	const result = search_sound_files(files, { ...params, query });
	return result.total > 0 ? { query, ...result } : undefined;
};

/**
 * Find sounds which are only known to belong to a model by their name. This is the only way to find the engines
 * of some vehicles, as no data table leads to them.
 * @param {string} model_file
 * @param {Set<number>} known - IDs of files to leave out
 * @returns {{ query: string, total: number, items: object[] }|undefined}
 */
const find_sounds_by_model_name = (model_file, known) => {
	const files = core.view.listfileSounds.map(listfile.parseFileEntry).filter(entry => !is_speech(entry) && !entry.file_path.toLowerCase().startsWith(MUSIC_FOLDER));
	const query = find_part_of_sounds(get_base_name(model_file), files);
	if (query === undefined)
		return undefined;

	const result = search_sound_files(files.filter(({ file_data_id }) => !known.has(file_data_id)), { query, limit: MAX_SIMILAR_FILES });
	return result.total > 0 ? { query, ...result } : undefined;
};

const get_place_reference = ({ id, is_building }) => is_building ? 'building:' + id : id;

const get_ancestors = (place) => {
	const ancestors = [];
	for (let parent = place.parent; parent !== undefined; parent = parent.parent)
		ancestors.push(parent);

	return ancestors;
};

// some buildings have no name, but what they are in does.
const get_nearest_name = place => [place, ...get_ancestors(place)].find(({ name }) => name !== '')?.name;

const describe_place = async (place) => {
	const ancestors = get_ancestors(place);
	const map_id = [place, ...ancestors].find(({ map_id }) => map_id !== undefined)?.map_id;
	const map = map_id === undefined ? undefined : await db2.Map.getRow(map_id);
	return { id: get_place_reference(place), name: place.name || undefined, map: map?.MapName_lang, part_of: ancestors.find(({ name }) => name !== '' && name !== place.name)?.name };
};

const get_all_parts = place => place.parts.flatMap(part => [part, ...get_all_parts(part)]);

/**
 * Get what plays at a place. If it has no music, for example, it has that of what it is in.
 * @param {Place} place
 * @param {Place} [area] - Where it is on a map, which is not known for all buildings
 * @returns {Array<SoundUse & { from?: string }>}
 */
const get_place_uses = (place, area) => {
	// an inn can be an area without any sounds, and a building in it which has them.
	const buildings = get_all_parts(place).filter(({ name }) => name === place.name);
	const outer_places = [place, ...get_ancestors(place)];
	const surroundings = area === undefined || outer_places.some(({ is_building }) => !is_building) ? [] : [area, ...get_ancestors(area)];
	const sources = [place, ...buildings, ...outer_places.slice(1), ...surroundings];

	return DBSounds.PLACE_SOUNDS.flatMap(kind => {
		const source = sources.find(({ sounds }) => sounds[kind].length > 0);
		return source === undefined ? [] : source.sounds[kind].map(use => source.name === place.name ? use : { ...use, from: get_nearest_name(source) });
	});
};

/**
 * Get the sounds of several places, each of them once.
 * @param {Place[]} places
 * @param {Set<number>} [known] - Sound kits to leave out
 * @param {function(Place): SoundUse[]} [get_uses] - Only those of their own by default
 * @returns {Array<SoundUse & { places: string[] }>}
 */
const get_uses_of_places = (places, known = new Set(), get_uses = ({ sounds }) => Object.values(sounds).flat()) => {
	const result = new Map();
	for (const place of places) {
		for (const use of get_uses(place).filter(({ id }) => !known.has(id))) {
			const key = use.use + ':' + use.id;
			if (!result.has(key))
				result.set(key, { ...use, places: new Set() });

			result.get(key).places.add(get_nearest_name(place) ?? place.file);
		}
	}

	return [...result.values()].map(use => ({ ...use, places: [...use.places].filter(name => name !== undefined) }));
};

const get_kit_ids = place => new Set([...get_place_uses(place), ...get_uses_of_places(get_all_parts(place))].map(use => use.id));

/**
 * Leave out places which do not matter for finding the sounds of one of them, as many have the same name.
 * @param {Place[]} places
 * @returns {Place[]} at least one of them
 */
const get_distinct_places = (places) => {
	const outermost = places.filter(place => !get_ancestors(place).some(parent => places.includes(parent)));
	const sorted = outermost.map(place => ({ place, kit_ids: get_kit_ids(place) })).sort((a, b) => b.kit_ids.size - a.kit_ids.size);

	const distinct = [];
	for (const entry of sorted) {
		if (!distinct.some(({ kit_ids }) => entry.kit_ids.isSubsetOf(kit_ids)))
			distinct.push(entry);
	}

	return distinct.map(({ place }) => place);
};

/**
 * Find an area of a map, or a building or room.
 * @param {string|number} reference
 * @returns {Promise<Place>}
 */
const find_place = async (reference) => {
	const { areas, buildings } = DBSounds;
	const text = String(reference).trim();
	const building_id = BUILDING_PATTERN.exec(text)?.[1];

	if (building_id !== undefined || /^\d+$/.test(text)) {
		const place = building_id !== undefined ? buildings.get(Number(building_id)) : areas.get(Number(text));
		if (place === undefined)
			throw new ApiError('NOT_FOUND', 'There is no place with the ID ' + text + '.');

		return place;
	}

	const name = text.toLowerCase();
	const places = new Set([...areas.values(), ...buildings.values()]);
	const matches = [...places].filter(place => place.name.toLowerCase() === name);

	if (matches.length === 0) {
		const suggestions = suggest(new Set([...places].map(place => place.name)), name);
		throw new ApiError('NOT_FOUND', 'There is no zone, town or building named ' + text + '. Names are in the language of the game that is open.', suggestions.length > 0 ? { suggestions } : {});
	}

	const distinct = get_distinct_places(matches);
	if (distinct.length > 1)
		throw new ApiError('AMBIGUOUS', 'There are several places named ' + text + ' with different sounds, use the ID of one of them.', { places: { total: distinct.length, items: await Promise.all(distinct.slice(0, 20).map(describe_place)) } });

	return distinct[0];
};

const describe_uses_of_places = async (uses, page) => {
	const existing = uses.filter(({ id }) => get_existing_files(id).length > 0);
	const items = await describe_uses(get_page(existing, page).items, false, ({ places }) => ({ places: get_page(places, { limit: MAX_LISTED_NAMES }) }));
	return { total: existing.length, items };
};

const list_sounds_of_place = async (reference, page) => {
	const place = await find_place(reference);
	const uses = get_place_uses(place);
	const others = get_uses_of_places(get_all_parts(place), new Set(uses.map(use => use.id)));

	return {
		place: await describe_place(place),
		sounds: await describe_uses(uses, false, ({ from }) => ({ from })),
		inside: await describe_uses_of_places(others, page)
	};
};

const list_sounds_at_position = async (map_reference, position, radius, page, context) => {
	await maps.load_data(context);

	const map = maps.find_map(map_reference);
	const { tiles, building } = await maps.read_map(map);
	if (tiles.length === 0 && building !== undefined)
		throw new ApiError('INVALID', map.name + ' is a single building without terrain. Use its file as the model to get the sounds of all its rooms.', { building });

	const { place, area, nearby } = await find_places_at(map, position, radius);
	const uses = place === undefined ? [] : get_place_uses(place, area);
	const others = get_uses_of_places(nearby, new Set(uses.map(use => use.id)), other => get_place_uses(other, area));

	// the map and what it is a part of are only known for buildings if they belong to an area.
	const description = place === undefined ? {} : await describe_place(place);
	const part_of = description.part_of ?? (area?.name !== description.name ? area?.name : undefined);

	return {
		place: { ...description, map: map.name, part_of, model: place?.file },
		sounds: await describe_uses(uses, false, ({ from }) => ({ from })),
		nearby: await describe_uses_of_places(others, page)
	};
};

/**
 * Get which animations have each event of a model, along with those that play a sound of their own.
 * @param {Model} model
 * @returns {Promise<{ animations: Map<string, string[]>, uses: SoundUse[] }>}
 */
const read_events = async (model) => {
	const exporter = new M2Exporter(model.data, [], model.file_data_id);
	await exporter.loadRig();
	await exporter.loadAnimations(null);

	const { animations, events } = exporter.getAnimations(null);
	const names = new Map();
	const uses = new Map();

	for (const [index, animation] of animations.entries()) {
		for (const { id, data } of events[index]) {
			if (!names.has(id))
				names.set(id, new Set());

			names.get(id).add(AnimationSelection.get_animation_name(animation));

			if (SOUND_EVENT_PATTERN.test(id) && DBSounds.get_files(data).length > 0)
				uses.set(id + data, { use: 'Animation', id: data, event: id });
		}
	}

	return { animations: new Map([...names].map(([id, names]) => [id, [...names]])), uses: [...uses.values()] };
};

/**
 * Describe the sounds of a creature or model, along with the animations that play them.
 * @param {Model} model
 * @param {SoundUse[]} uses
 * @returns {Promise<{ sounds: object[], events: object|undefined, similar: object|undefined }>}
 */
const describe_model_sounds = async (model, uses) => {
	const { animations, uses: event_uses } = model.type === MODEL_TYPE_M2 ? await read_events(model) : { animations: new Map(), uses: [] };

	// several events can play the same sound. Without the one for footsteps, there are none.
	const merged = new Map();
	for (const { use, id, event, grounds } of [...uses, ...event_uses]) {
		if (event === DBSounds.FOOTSTEP_EVENT && !animations.has(event))
			continue;

		const key = use + ':' + id;
		if (!merged.has(key))
			merged.set(key, { use, id, grounds, events: new Set() });

		if (animations.has(event))
			merged.get(key).events.add(EventMapper.get_event_name(event));
	}

	const sounds = await describe_uses([...merged.values()], true, ({ grounds, events }) => ({ grounds, events: events.size > 0 ? [...events] : undefined }));
	const used = [...animations].map(([id, names]) => [EventMapper.get_event_name(id), names]).filter(([name]) => sounds.some(({ events }) => events?.includes(name)));

	return {
		sounds,
		events: used.length > 0 ? Object.fromEntries(used.map(([name, names]) => [name, get_page(names, { limit: MAX_LISTED_NAMES })])) : undefined,
		similar: model.type === MODEL_TYPE_M2 ? find_sounds_by_model_name(model.file, new Set([...merged.values()].flatMap(({ id }) => DBSounds.get_files(id)))) : undefined
	};
};

const list_sounds_of_creature = async (reference, context) => {
	await creatures.load_data(context);

	const { creature, model } = await creatures.read_creature(reference, context);
	return {
		creature: { id: creature.kind ? undefined : creature.id, name: creature.name, model: model.file },
		...await describe_model_sounds(model, await DBSounds.get_creature_sounds(creature.displayID))
	};
};

const list_sounds_of_model = async (reference, page) => {
	const model = await read_model(reference);
	const result = { model: { file: model.file, file_data_id: model.file_data_id }, ...await describe_model_sounds(model, await DBSounds.get_model_sounds(model.file_data_id)) };
	if (model.type !== MODEL_TYPE_WMO)
		return result;

	const { wmoID } = await load_wmo(model);
	const places = [...new Set(DBSounds.buildings.values())].filter(({ wmo_id }) => wmo_id === wmoID);
	return { ...result, inside: await describe_uses_of_places(get_uses_of_places(places), page) };
};

/**
 * Get where the caller wants the files of a sound to be.
 * @param {string|undefined} parent - Folder for all sounds
 * @param {{ folder?: string, name?: string }} entry
 * @returns {{ folder: string, name: string|undefined }|undefined} undefined if this is up to the game
 */
const get_target = (parent, { folder, name }) => {
	if (folder === undefined && name === undefined)
		return undefined;

	// sounds are never converted, so this can't choose another type.
	const base_name = name?.replace(/\.(ogg|mp3)$/i, '');
	if (base_name !== undefined && !is_valid_name(base_name))
		throw new ApiError('INVALID', name + ' is not a valid name for a file. Use folder for the folder that it is in.');

	return { folder: get_subfolder(parent, folder ?? ''), name: base_name };
};

/**
 * Give files different names, if they would have the same one in a folder that the caller chose.
 * @param {Array<{ folder: string, name: string }>} targets
 */
const number_targets = (targets) => {
	for (const same of Map.groupBy(targets, ({ folder, name }) => path.join(folder, name).toLowerCase()).values()) {
		if (same.length > 1)
			same.forEach((target, index) => target.name += '_' + (index + 1));
	}
};

/**
 * Get the files of a sound.
 * @param {string|number} reference
 * @param {{ on_progress: function }} context
 * @returns {Promise<{ kit_id: number|undefined, file_data_ids: number[] }>}
 */
const find_sound = async (reference, context) => {
	const kit_id = KIT_PATTERN.exec(String(reference).trim())?.[1];
	if (kit_id === undefined)
		return { file_data_ids: [find_file(reference, core.view.listfileSounds).file_data_id] };

	await load_data(context);

	const file_data_ids = get_existing_files(Number(kit_id));
	if (file_data_ids.length === 0)
		throw new ApiError('NOT_FOUND', 'There is no sound ' + reference + ' with files in this version of the game.');

	return { kit_id: Number(kit_id), file_data_ids };
};

const read_sound = async (file_data_id) => {
	const data = await get_game().getFile(file_data_id);
	const contents = data.readBuffer(undefined, false);
	const info = get_audio_info(contents);
	data.seek(0);

	if (info === undefined)
		throw new ApiError('INVALID', get_file_name(file_data_id) + ' is not a sound.');

	const sample_count = Math.round(info.seconds * info.sample_rate);
	return { data, contents, sample_count, info: { ...info, seconds: round(info.seconds) } };
};

const round_level = level => Math.round(level * 10) / 10 + 0;

// only the application itself can do this.
const can_decode = () => typeof OfflineAudioContext !== 'undefined';

/**
 * Decode a file.
 * @param {Buffer} contents
 * @param {AudioInfo} info
 * @param {number} sample_count
 * @returns {Promise<Float32Array[]>} Samples of each channel
 */
const decode_sound = async (contents, { channels, sample_rate }, sample_count) => {
	// samples are only the ones in the file at the same rate. Decoding empties what it gets, so this is a copy.
	const audio = await new OfflineAudioContext(channels, 1, sample_rate).decodeAudioData(new Uint8Array(contents).buffer);

	// OGG files have some more samples than they should be played with, to fill their last block.
	return Array.from({ length: audio.numberOfChannels }, (_, index) => audio.getChannelData(index).subarray(0, sample_count));
};

const describe_loudness = (samples, sample_rate) => {
	const result = measure_loudness(samples, sample_rate);
	if (result === undefined)
		return { is_silent: true };

	const { loudness, loudest, peak, silence } = result;
	return {
		loudness: round_level(loudness),
		loudest: round_level(loudest),
		peak: round_level(peak),
		silence: { start: round(silence.start), end: round(silence.end) }
	};
};

const describe_file = async (file_data_id) => {
	const entry = { file: get_file_name(file_data_id), file_data_id };
	try {
		const { contents, sample_count, info } = await read_sound(file_data_id);
		const loudness = can_decode() ? describe_loudness(await decode_sound(contents, info, sample_count), info.sample_rate) : {};
		return { ...entry, ...info, ...loudness, file_size: contents.length };
	} catch (e) {
		return { ...entry, error: ApiError.from(e) };
	}
};

const search_sounds = {
	title: 'Search sounds',
	description: 'Find sounds and music by words in their file name, such as "wind loop" or "tavern". Names are in English, but often abbreviated. Those with the whole words come first, and speech comes last. If there are none, similar can have what was found with a part of the query. To find the sounds of a certain place, creature or model, use list_sounds instead.',
	params: {
		type: 'object',
		properties: {
			query: { type: 'string', minLength: 1, description: 'Words which all have to be in the file name, including its folders.' },
			speech: { type: 'boolean', default: true, description: 'Whether to include speech, which is more than half of all files and has vo_ in its name.' },
			...get_page_params(50, 1000)
		},
		required: ['query']
	},

	run: async (params) => {
		get_game();

		const files = core.view.listfileSounds.map(listfile.parseFileEntry).filter(entry => params.speech || !is_speech(entry));
		const { total, items } = search_sound_files(files, params);
		return { total, sounds: items, similar: total === 0 ? find_similar_sounds(files, params) : undefined };
	}
};

const list_sounds = {
	title: 'List the sounds of something',
	description: 'Get the sounds that the game uses for a place, creature or model, and when it plays them. For places, this is the music and background, and what is inside has the sounds of smaller places in it. For a position on a map, this is what plays right there, and what is nearby has the sounds of other places within the radius. For creatures, mounts and pets, this includes what NPCs say to players, and footsteps on each kind of ground. Events are when animations play a sound, describe_model with details has their times. The game chooses one of the files of a sound at random, of which only the first are listed. Use describe_sounds for all of them and their length. Distances are in yards. Volume and pitch are factors, which are 1 if left out, and a pitch_variation is how much higher or lower it is at random. For creatures and models, similar has other files with a similar name, which the game has no data about, such as the engines of some vehicles.',
	params: {
		type: 'object',
		properties: {
			place: { type: ['string', 'integer'], minLength: 1, description: 'Name of a zone, town, dungeon, building or room, such as Grizzly Hills, or the ID of one if there are several with this name.' },
			creature: creatures.CREATURE_PARAM,
			model: { ...MODEL_PARAM, description: 'File name or file data ID of a model, such as that of a building, door or creature. See search_models.' },
			position: { ...maps.POSITION_PARAM, description: 'Position in the game, such as that of a place from search_maps or export_map_area. With its height as the third number, this also finds the room of a building.' },
			map: { ...maps.MAP_PARAM, description: 'Map that the position is on, such as azeroth. See search_maps.' },
			radius: { ...maps.RADIUS_PARAM, description: 'How far away from the position to look for what is nearby, in yards. This is ' + DEFAULT_RADIUS + ' if left out.' },
			limit: { ...PLACE_PAGE_PARAMS.limit, description: 'How many of the sounds inside of a place or nearby to return at most.' },
			offset: { ...PLACE_PAGE_PARAMS.offset, description: 'How many of these to skip, for getting further ones.' }
		}
	},

	run: async (params, context) => {
		get_game();

		const { place, creature, model, position, map, radius } = params;
		if ([place, creature, model, position].filter(reference => reference !== undefined).length !== 1)
			throw new ApiError('INVALID', 'Exactly one of place, creature, model and position is required.');

		if ((map === undefined) !== (position === undefined) || (radius !== undefined && position === undefined))
			throw new ApiError('INVALID', 'A position needs the map that it is on, and map and radius are only for positions.');

		await load_data(context);

		if (place !== undefined)
			return await list_sounds_of_place(place, params);

		if (position !== undefined)
			return await list_sounds_at_position(map, position, radius ?? DEFAULT_RADIUS, params, context);

		return creature !== undefined ? await list_sounds_of_creature(creature, context) : await list_sounds_of_model(model, params);
	}
};

const describe_sounds = {
	title: 'Describe sounds',
	description: 'Get the length, size and loudness of sounds, to choose between them without exporting any, or to give them the same loudness in a game. loudness is the average of a file and loudest that of its loudest 0.4 seconds, both in LUFS like in other audio software. Closer to 0 is louder, and 10 more sounds about twice as loud. peak is the highest sample in dBFS, and can be a little above 0. silence has the seconds at the start and end which are below -60 dBFS, such as gaps to cut off before repeating a sound. is_silent means that nothing can be heard at all. All of this is about the file itself. The volume of a sound is how loud the game plays it, where 0.5 is 6 dB less. There is no way to listen to sounds here, but preview_sounds shows what they are like, and the user can listen to them in the Audio tab of the application.',
	params: {
		type: 'object',
		properties: { sounds: { type: 'array', minItems: 1, maxItems: MAX_DESCRIBED_FILES, items: SOUND_PARAM } },
		required: ['sounds']
	},

	run: async (params, context) => {
		get_game();

		const sounds = [];
		let count = 0;

		for (const [index, sound] of params.sounds.entries()) {
			context.on_progress({ message: String(sound), current: index + 1, total: params.sounds.length });

			try {
				const { kit_id, file_data_ids } = await find_sound(sound, context);
				count += file_data_ids.length;
				if (count > MAX_DESCRIBED_FILES)
					throw new ApiError('INVALID', 'Together, these sounds have more than ' + MAX_DESCRIBED_FILES + ' files.');

				const files = [];
				for (const id of file_data_ids)
					files.push(await describe_file(id));

				sounds.push(kit_id === undefined ? { sound, ...files[0] } : { sound, ...await describe_settings(kit_id), files });
			} catch (e) {
				sounds.push({ sound, error: ApiError.from(e) });
			}
		}

		return { sounds };
	}
};

/**
 * Choose which files to show, as sounds can have more of them than there is room for.
 * @param {number[]} counts - How many files each sound has
 * @param {number} room
 * @returns {number[]} How many to show of each
 */
const share_room = (counts, room) => {
	const shares = counts.map(() => 0);
	while (room > 0 && shares.some((share, index) => share < counts[index])) {
		for (let index = 0; index < counts.length && room > 0; index++) {
			if (shares[index] < counts[index]) {
				shares[index]++;
				room--;
			}
		}
	}

	return shares;
};

const preview_sounds = {
	title: 'Look at sounds',
	description: 'Get a picture of up to 16 sounds, with their number and file name below them, to choose between them without exporting any. For each of them, the blue curve at the top is its volume over time, where a higher one sounds louder. Below that is its pitch, from 40 Hz at the bottom to 16000 Hz at the top, with labels at 100, 1k and 10k. The brighter a color, the louder this pitch is, compared to the loudest one of the same sound. Short noises such as a knock are bright vertical lines, tones such as those of music are horizontal ones, a rumble is only bright at the bottom, and wind or rain is an even area. All of them are drawn with the same width, so look at the times below them. For the loudness in numbers, see describe_sounds.',
	params: {
		type: 'object',
		properties: { sounds: { type: 'array', minItems: 1, maxItems: pictures.MAX_ITEMS, items: { ...SOUND_PARAM, description: SOUND_PARAM.description + ' If there is no room for all of them, some are left out.' } } },
		required: ['sounds']
	},

	run: async (params, context) => {
		get_game();

		const found = [];
		for (const sound of params.sounds) {
			try {
				found.push({ sound, items: (await find_sound(sound, context)).file_data_ids.map(file_data_id => ({ sound, file_data_id })) });
			} catch (error) {
				found.push({ sound, items: [{ sound, error }] });
			}
		}

		const shares = share_room(found.map(({ items }) => items.length), pictures.MAX_ITEMS);
		const items = found.flatMap(({ items }, index) => items.slice(0, shares[index]));
		const left_out = found.map(({ sound, items }, index) => ({ sound, files: items.length - shares[index] })).filter(({ files }) => files > 0);

		const picture = await pictures.create_picture(items, ({ sound }) => ({ sound }), context, async ({ file_data_id, error }, size) => {
			if (error !== undefined)
				throw error;

			const { contents, sample_count, info } = await read_sound(file_data_id);
			const samples = await decode_sound(contents, info, sample_count);
			const file = get_file_name(file_data_id);
			return { image: draw_sound(samples, info.sample_rate, size), name: path.basename(file), details: { file, file_data_id, seconds: info.seconds } };
		});

		return { ...picture, left_out: left_out.length > 0 ? left_out : undefined };
	}
};

const export_sounds = {
	title: 'Export sounds',
	changes: 'files',
	description: 'Export sounds and music as the original OGG and MP3 files of the game. Each file is reported separately, so check which of them are ok.',
	params: {
		type: 'object',
		properties: {
			sounds: { type: 'array', minItems: 1, maxItems: 500, items: EXPORTED_SOUND_PARAM },
			folder: FOLDER_PARAM,
			overwrite: OVERWRITE_PARAM
		},
		required: ['sounds']
	},

	run: async (params, context) => {
		get_game();

		// sounds can have files in common, which are only exported several times if they go to different places.
		const items = new Map();
		for (const entry of params.sounds) {
			const { sound, ...choice } = typeof entry === 'object' ? entry : { sound: entry };
			try {
				const chosen = get_target(params.folder, choice);
				for (const file_data_id of (await find_sound(sound, context)).file_data_ids) {
					const target = chosen && { ...chosen, name: chosen.name ?? sound_exporter.get_export_base_name(get_file_name(file_data_id), file_data_id) };
					const key = file_data_id + ':' + (target ? path.join(target.folder, target.name).toLowerCase() : '');
					if (!items.has(key))
						items.set(key, { sound, file_data_id, target });
				}
			} catch (error) {
				items.set(entry, { sound, error });
			}
		}

		if (items.size > MAX_EXPORTED_FILES)
			throw new ApiError('INVALID', 'These sounds have ' + items.size + ' files, but only ' + MAX_EXPORTED_FILES + ' can be exported at once.');

		number_targets([...items.values()].flatMap(({ target }) => target ?? []));

		const report = await export_items(params, [...items.values()], ({ sound, file_data_id }) => ({ sound, file_data_id }), context, async ({ file_data_id, target, error }, { claim }) => {
			if (error !== undefined)
				throw error;

			const { data, info } = await read_sound(file_data_id);
			const file = get_file_name(file_data_id);
			const name = sound_exporter.get_export_name(file, file_data_id, data);
			const out = target === undefined ? claim(name) : claim(path.join(target.folder, target.name + path.extname(name)), { is_exact: true });
			if (core.config.overwriteFiles || !await generics.fileExists(out))
				await data.writeToFile(out);

			return { file, file_data_id, ...info };
		}, { available_options: {}, can_import: false });

		// these are the same as output, unlike for models.
		return { ...report, results: report.results.map(({ files, ...result }) => result) };
	}
};

module.exports = { share_room, operations: { search_sounds, list_sounds, describe_sounds, preview_sounds, export_sounds } };
