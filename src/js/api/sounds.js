/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// The game never refers to files of sounds, but to sound kits, which it chooses one of the files from.
// They are referred to as kit:ID here, so that they can be used wherever a file can.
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
const ApiError = require('./api-error');
const { get_page_params } = require('./params');
const { suggest, get_page, round } = require('./search');
const { get_game } = require('./game');
const { find_file, search_files } = require('./files');
const { FOLDER_PARAM, OVERWRITE_PARAM, export_items } = require('./export-session');
const { MODEL_TYPE_M2, MODEL_TYPE_WMO, MODEL_PARAM, read_model, load_wmo } = require('./models');
const creatures = require('./creatures');

const KIT_PATTERN = /^kit:(\d+)$/i;
const BUILDING_PATTERN = /^building:(\d+)$/i;

// events which have a sound of their own. Those of others, such as wing flaps, depend on the creature.
const SOUND_EVENT_PATTERN = /^\$(DSL|DSO|CSD|GO\d)$/;

const MAX_LISTED_FILES = 3;
const MAX_LISTED_NAMES = 10;
const MAX_DESCRIBED_FILES = 200;
const MAX_EXPORTED_FILES = 500;

const SOUND_PARAM = { type: ['string', 'integer'], minLength: 1, description: 'File name of a sound in the game, such as sound/music/zonemusic/dmf_l70etc01.mp3, or its file data ID, see search_sounds. For all files of a sound from list_sounds, its reference, such as kit:12345.' };

const PLACE_PAGE_PARAMS = get_page_params(25, 500);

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
	const { loops, volume = 1, min_distance, max_distance } = await DBSounds.get_settings(kit_id) ?? {};
	return {
		loops: loops || undefined,
		volume: volume === 1 ? undefined : round(volume),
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
	return { id: get_place_reference(place), name: place.name || undefined, map: map?.MapName_lang, part_of: ancestors.find(({ name }) => name !== '')?.name };
};

const get_all_parts = place => place.parts.flatMap(part => [part, ...get_all_parts(part)]);

/**
 * Get what plays at a place. If it has no music, for example, it has that of what it is in.
 * @param {Place} place
 * @returns {Array<SoundUse & { from?: string }>}
 */
const get_place_uses = (place) => {
	// an inn can be an area without any sounds, and a building in it which has them.
	const buildings = get_all_parts(place).filter(({ name }) => name === place.name);
	const sources = [place, ...buildings, ...get_ancestors(place)];

	return DBSounds.PLACE_SOUNDS.flatMap(kind => {
		const source = sources.find(({ sounds }) => sounds[kind].length > 0);
		return source === undefined ? [] : source.sounds[kind].map(use => source.name === place.name ? use : { ...use, from: get_nearest_name(source) });
	});
};

/**
 * Get the sounds of several places, each of them once.
 * @param {Place[]} places
 * @param {Set<number>} [known] - Sound kits to leave out
 * @returns {Array<SoundUse & { places: string[] }>}
 */
const get_uses_of_places = (places, known = new Set()) => {
	const result = new Map();
	for (const place of places) {
		for (const use of Object.values(place.sounds).flat().filter(({ id }) => !known.has(id))) {
			const key = use.use + ':' + use.id;
			if (!result.has(key))
				result.set(key, { ...use, places: new Set() });

			result.get(key).places.add(get_nearest_name(place));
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
 * @returns {Promise<{ sounds: object[], events: object|undefined }>}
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

	return { sounds, events: used.length > 0 ? Object.fromEntries(used.map(([name, names]) => [name, get_page(names, { limit: MAX_LISTED_NAMES })])) : undefined };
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
	const info = get_audio_info(data.readBuffer(undefined, false));
	data.seek(0);

	if (info === undefined)
		throw new ApiError('INVALID', get_file_name(file_data_id) + ' is not a sound.');

	return { data, info: { ...info, seconds: round(info.seconds) } };
};

const describe_file = async (file_data_id) => {
	const entry = { file: get_file_name(file_data_id), file_data_id };
	try {
		const { data, info } = await read_sound(file_data_id);
		return { ...entry, ...info, file_size: data.byteLength };
	} catch (e) {
		return { ...entry, error: ApiError.from(e) };
	}
};

const search_sounds = {
	title: 'Search sounds',
	description: 'Find sounds and music by words in their file name, such as "wind loop" or "tavern". Names are in English, but often abbreviated. To find the sounds of a certain place, creature or model, use list_sounds instead.',
	params: {
		type: 'object',
		properties: {
			query: { type: 'string', minLength: 1, description: 'Words which all have to be in the file name, including its folders.' },
			...get_page_params(50, 1000)
		},
		required: ['query']
	},

	run: async (params) => {
		get_game();

		const { total, items } = search_files(core.view.listfileSounds.map(listfile.parseFileEntry), params);
		return { total, sounds: items };
	}
};

const list_sounds = {
	title: 'List the sounds of something',
	description: 'Get the sounds that the game uses for a place, creature or model, and when it plays them. For places, this is the music and background, and what is inside has the sounds of smaller places in it. For creatures, mounts and pets, this includes what NPCs say to players, and footsteps on each kind of ground. Events are when animations play a sound, describe_model with details has their times. The game chooses one of the files of a sound at random, of which only the first are listed. Use describe_sounds for all of them and their length. Distances are in yards, volumes are 1 if left out.',
	params: {
		type: 'object',
		properties: {
			place: { type: ['string', 'integer'], minLength: 1, description: 'Name of a zone, town, dungeon, building or room, such as Grizzly Hills, or the ID of one if there are several with this name.' },
			creature: creatures.CREATURE_PARAM,
			model: { ...MODEL_PARAM, description: 'File name or file data ID of a model, such as that of a building, door or creature. See search_models.' },
			limit: { ...PLACE_PAGE_PARAMS.limit, description: 'How many of the sounds inside of a place to return at most.' },
			offset: { ...PLACE_PAGE_PARAMS.offset, description: 'How many of these to skip, for getting further ones.' }
		}
	},

	run: async (params, context) => {
		get_game();

		const { place, creature, model } = params;
		if ([place, creature, model].filter(reference => reference !== undefined).length !== 1)
			throw new ApiError('INVALID', 'Exactly one of place, creature and model is required.');

		await load_data(context);

		if (place !== undefined)
			return await list_sounds_of_place(place, params);

		return creature !== undefined ? await list_sounds_of_creature(creature, context) : await list_sounds_of_model(model, params);
	}
};

const describe_sounds = {
	title: 'Describe sounds',
	description: 'Get the length and size of sounds, to choose between them without exporting any. There is no way to listen to them here, but the user can do so in the Audio tab of the application.',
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

const export_sounds = {
	title: 'Export sounds',
	changes: 'files',
	description: 'Export sounds and music as the original OGG and MP3 files of the game. Each file is reported separately, so check which of them are ok.',
	params: {
		type: 'object',
		properties: {
			sounds: { type: 'array', minItems: 1, maxItems: 500, items: SOUND_PARAM },
			folder: FOLDER_PARAM,
			overwrite: OVERWRITE_PARAM
		},
		required: ['sounds']
	},

	run: async (params, context) => {
		get_game();

		// sounds can have files in common.
		const items = new Map();
		for (const sound of new Set(params.sounds)) {
			try {
				for (const file_data_id of (await find_sound(sound, context)).file_data_ids)
					items.set(file_data_id, items.get(file_data_id) ?? { sound, file_data_id });
			} catch (error) {
				items.set(sound, { sound, error });
			}
		}

		if (items.size > MAX_EXPORTED_FILES)
			throw new ApiError('INVALID', 'These sounds have ' + items.size + ' files, but only ' + MAX_EXPORTED_FILES + ' can be exported at once.');

		const report = await export_items(params, [...items.values()], ({ sound, file_data_id }) => ({ sound, file_data_id }), context, async ({ file_data_id, error }, { claim }) => {
			if (error !== undefined)
				throw error;

			const { data, info } = await read_sound(file_data_id);
			const file = get_file_name(file_data_id);
			const out = claim(sound_exporter.get_export_name(file, file_data_id, data));
			if (core.config.overwriteFiles || !await generics.fileExists(out))
				await data.writeToFile(out);

			return { file, file_data_id, ...info };
		}, { available_options: {}, can_import: false });

		// these are the same as output, unlike for models.
		return { ...report, results: report.results.map(({ files, ...result }) => result) };
	}
};

module.exports = { operations: { search_sounds, list_sounds, describe_sounds, export_sounds } };
