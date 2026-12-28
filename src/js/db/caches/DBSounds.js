/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// What the game uses sounds for. It never refers to files, but to sound kits, which it chooses one of the files from.
const log = require('../../log');
const db2 = require('../../casc/db2');

const FLAG_LOOPING = 0x200;

// columns of CreatureSoundData, along with the event of animations that plays them, if there is one. The others
// have something else in them: SoundFootstepID depends on the ground, and CreatureSoundDataIDPet is another row.
const CREATURE_SOUNDS = [
	{ column: 'SoundAlertID', use: 'Noticing someone' },
	{ column: 'SoundAggroID', use: 'Starting to fight' },
	{ column: 'BattleShoutSoundID', use: 'Battle shout' },
	{ column: 'BattleShoutCriticalSoundID', use: 'Critical battle shout' },
	{ column: 'WindupSoundID', use: 'Attack wind-up' },
	{ column: 'WindupCriticalSoundID', use: 'Critical attack wind-up' },
	{ column: 'SoundExertionID', use: 'Attack' },
	{ column: 'SoundExertionCriticalID', use: 'Critical attack' },
	{ column: 'CustomAttack', use: 'Special attack', get_event: index => '$AH' + index },
	{ column: 'ChargeSoundID', use: 'Charge' },
	{ column: 'ChargeCriticalSoundID', use: 'Critical charge' },
	{ column: 'TauntSoundID', use: 'Taunt' },
	{ column: 'SpellCastDirectedSoundID', use: 'Casting a spell' },
	{ column: 'SoundInjuryID', use: 'Wound' },
	{ column: 'SoundInjuryCriticalID', use: 'Critical wound' },
	{ column: 'SoundInjuryCrushingBlowID', use: 'Crushing wound' },
	{ column: 'SoundStunID', use: 'Stun' },
	{ column: 'SoundDeathID', use: 'Death' },
	{ column: 'BirthSoundID', use: 'Birth', get_event: () => '$BRT' },
	{ column: 'LoopSoundID', use: 'All the time' },
	{ column: 'SoundStandID', use: 'Standing' },
	{ column: 'SoundFidget', use: 'Fidget', get_event: index => '$FD' + (index + 1) },
	{ column: 'SoundWingFlapID', use: 'Wing flap', get_event: () => '$WNG' },
	{ column: 'SoundWingGlideID', use: 'Gliding', get_event: () => '$WGG' },
	{ column: 'SoundJumpStartID', use: 'Jump' },
	{ column: 'SoundJumpEndID', use: 'Landing' },
	{ column: 'SubmergeSoundID', use: 'Submerging' },
	{ column: 'SubmergedSoundID', use: 'Being submerged' },
	{ column: 'SoundPetAttackID', use: 'Pet attacking' },
	{ column: 'SoundPetOrderID', use: 'Pet getting an order' },
	{ column: 'SoundPetDismissID', use: 'Pet being dismissed' }
];

// what places have, of which each is taken from what they are in if they have none of their own.
const PLACE_SOUNDS = ['music', 'intro', 'background', 'underwater_music', 'underwater_intro', 'underwater_background'];

// in place of the number of a room.
const WHOLE_BUILDING = -1;

const FOOTSTEP_EVENT = '$FSD';

// what happens to objects such as doors and chests, by EventIndex of GameObjectDisplayInfoXSoundKit.
const OBJECT_USES = ['Being closed or standing', 'Opening', 'In use', 'Closing', 'Being destroyed', 'Being open', 'Custom animation 1', 'Custom animation 2', 'Custom animation 3', 'Custom animation 4'];

// columns of NPCSounds.
const VOICE_USES = ['Greeting', 'Farewell', 'Being clicked too often', 'Acknowledging'];

/**
 * What the game uses a sound kit for.
 * @typedef {object} SoundUse
 * @property {string} use
 * @property {number} id - Of the sound kit
 * @property {string} [event] - Of animations, which plays it
 * @property {string[]} [grounds] - What a footstep is on
 */

/**
 * An area of a map, or a building or room in it.
 * @typedef {object} Place
 * @property {number} id - Buildings and rooms have IDs of their own
 * @property {boolean} is_building - Whether it is a building or room
 * @property {string} name - Can be empty for buildings
 * @property {Place|undefined} parent - What it is in, which is not known for all buildings
 * @property {Place[]} parts - What is in it
 * @property {number|undefined} map_id - Unknown for buildings
 * @property {number|undefined} wmo_id - ID of the model of a building
 * @property {string} [file] - Model of a building, only if it was found on a map
 * @property {Object<string, SoundUse[]>} sounds - By their kind, see PLACE_SOUNDS
 */

/** @type {Map<number, number[]>} */
const files = new Map();

/** @type {Map<number, Place>} */
const areas = new Map();

/** @type {Map<number, Place>} rooms with the same name are one place, which has several IDs */
const buildings = new Map();

/** @type {Map<string, object[]>} rows of WMOAreaTable, by the ID of the model and set of names */
let building_rows = new Map();

/** @type {Map<number, SoundUse[]>} */
const footsteps = new Map();

let get_sounds_of_row = null;
let init_promise = null;

const load_files = async () => {
	for (const { SoundKitID, FileDataID } of (await db2.SoundKitEntry.getAllRows()).values()) {
		if (FileDataID === 0)
			continue;

		if (files.has(SoundKitID))
			files.get(SoundKitID).push(FileDataID);
		else
			files.set(SoundKitID, [FileDataID]);
	}
};

const has_same_files = (a, b) => a === b || (files.get(a) ?? []).toSorted().join() === (files.get(b) ?? []).toSorted().join();

/**
 * Many sounds are the same by day and by night, even if they are different sound kits.
 * @param {string} use
 * @param {number} day
 * @param {number} night
 * @returns {SoundUse[]}
 */
const get_uses = (use, day, night) => {
	const uses = has_same_files(day, night) ? [{ use, id: day }] : [{ use: use + ' by day', id: day }, { use: use + ' by night', id: night }];
	return uses.filter(({ id }) => files.has(id));
};

const set_parent = (place, parent) => {
	place.parent = parent;
	parent?.parts.push(place);
};

const get_unique = uses => [...new Map(uses.map(use => [use.use + ':' + use.id, use])).values()];

const merge_sounds = list => Object.fromEntries(PLACE_SOUNDS.map(kind => [kind, get_unique(list.flatMap(sounds => sounds[kind]))]));

const load_places = async () => {
	const music = await db2.ZoneMusic.getAllRows();
	const intros = await db2.ZoneIntroMusicTable.getAllRows();
	const ambience = await db2.SoundAmbience.getAllRows();
	const flavors = Map.groupBy((await db2.SoundAmbienceFlavor.getAllRows()).values(), row => row.SoundAmbienceID);

	const get_music = (id, use) => get_uses(use, ...(music.get(id)?.Sounds ?? []));
	const get_intro = (id, use) => get_uses(use, intros.get(id)?.SoundID, intros.get(id)?.SoundID);
	const get_background = (id, use) => [
		...get_uses(use, ...(ambience.get(id)?.AmbienceID ?? [])),
		...get_uses(use, ...(ambience.get(id)?.SoundKitID ?? [])),
		...(flavors.get(id) ?? []).flatMap(row => get_uses('Occasional ' + use.toLowerCase(), row.SoundEntriesIDDay, row.SoundEntriesIDNight))
	];

	const get_sounds = row => ({
		music: get_music(row.ZoneMusic, 'Music'),
		intro: get_intro(row.IntroSound, 'Music when entering'),
		background: get_background(row.AmbienceID, 'Background'),
		underwater_music: get_music(row.UwZoneMusic, 'Underwater music'),
		underwater_intro: get_intro(row.UwIntroSound, 'Underwater music when entering'),
		underwater_background: get_background(row.UwAmbience, 'Underwater background')
	});

	get_sounds_of_row = get_sounds;

	const rows = await db2.AreaTable.getAllRows();
	for (const [id, row] of rows)
		areas.set(id, { id, is_building: false, name: row.AreaName_lang.trim(), parent: undefined, parts: [], map_id: row.ContinentID, sounds: get_sounds(row) });

	for (const [id, row] of rows)
		set_parent(areas.get(id), areas.get(row.ParentAreaID));

	// a building can have different names, along with other sounds, depending on where it is.
	building_rows = Map.groupBy((await db2.WMOAreaTable.getAllRows()).values(), row => row.WMOID + ':' + row.NameSetID);
	for (const rows of building_rows.values()) {
		const whole = rows.find(row => row.WMOGroupID === WHOLE_BUILDING);
		const building_name = whole?.AreaName_lang.trim() ?? '';

		// rooms without a name are a part of the building.
		const by_name = Map.groupBy(whole ? [whole, ...rows] : rows, row => row.AreaName_lang.trim() || building_name);
		const area = areas.get(rows.find(row => row.AreaTableID > 0)?.AreaTableID);
		let building;

		for (const [name, rooms] of by_name) {
			const place = { id: rooms[0].ID, is_building: true, name, parent: undefined, parts: [], wmo_id: rooms[0].WMOID, sounds: merge_sounds(rooms.map(get_sounds)) };
			for (const { ID } of rooms)
				buildings.set(ID, place);

			set_parent(place, building ?? areas.get(rooms.find(row => row.AreaTableID > 0)?.AreaTableID) ?? area);
			if (rooms[0] === whole)
				building = place;
		}
	}
};

const load_footsteps = async () => {
	const grounds = await db2.TerrainTypeSounds.getAllRows();

	const by_creature = Map.groupBy((await db2.FootstepTerrainLookup.getAllRows()).values(), row => row.CreatureFootstepID);
	for (const [id, rows] of by_creature) {
		const get_steps = (use, column) => [...Map.groupBy(rows.filter(row => files.has(row[column])), row => row[column])].map(([id, rows]) => ({
			use, id, event: FOOTSTEP_EVENT, grounds: [...new Set(rows.map(row => grounds.get(row.TerrainSoundID)?.Name ?? 'Other'))]
		}));

		footsteps.set(id, [...get_steps('Footstep', 'SoundID'), ...get_steps('Footstep in water', 'SoundIDSplash')]);
	}
};

/**
 * Load what the game uses sounds for. This takes a few seconds, but only once.
 * @returns {Promise<void>}
 */
const initialize = () => init_promise ??= (async () => {
	await load_files();
	await load_places();
	await load_footsteps();
	log.write('Loaded %d sounds of %d areas and %d buildings and rooms', files.size, areas.size, buildings.size);
})();

/**
 * Get the rooms of a building that stands on a map. Unlike those in buildings, each of them only has its own
 * sounds, even if others have the same name. They are in their building, which is in the area of the room.
 * @param {number} wmo_id
 * @param {number} name_set - Which names and sounds it has at this place
 * @returns {Map<number, Place>} by the ID of their group, with WHOLE_BUILDING for all others
 */
const get_rooms = (wmo_id, name_set) => {
	const rows = building_rows.get(wmo_id + ':' + name_set) ?? building_rows.get(wmo_id + ':0') ?? [];
	const whole = rows.find(row => row.WMOGroupID === WHOLE_BUILDING);

	const create_place = (row, area, parent) => ({
		id: row.ID,
		is_building: true,
		name: row.AreaName_lang.trim() || area?.name || parent?.name || '',
		parent,
		parts: [],
		wmo_id,
		sounds: get_sounds_of_row(row)
	});

	return new Map(rows.map(row => {
		const area = areas.get(row.AreaTableID) ?? areas.get(whole?.AreaTableID);
		const building = whole === undefined || row === whole ? area : create_place(whole, undefined, area);
		return [row.WMOGroupID, create_place(row, areas.get(row.AreaTableID), building)];
	}));
};

/**
 * Get the files that the game chooses from for a sound.
 * @param {number} id - Of the sound kit
 * @returns {number[]} their file data IDs, empty if there is no such sound
 */
const get_files = id => files.get(id) ?? [];

/**
 * Get how the game plays a sound.
 * @param {number} id - Of the sound kit
 * @returns {Promise<{ loops: boolean, volume: number, pitch: number, pitch_up: number, pitch_down: number, min_distance: number, max_distance: number }|undefined>} volume and pitch are factors, which pitch_up and pitch_down are added to and subtracted from at random
 */
const get_settings = async (id) => {
	const row = await db2.SoundKit.getRow(id);
	if (!row)
		return undefined;

	return {
		loops: (row.Flags & FLAG_LOOPING) !== 0,
		volume: row.VolumeFloat,
		pitch: 1 + row.PitchAdjust,
		pitch_up: row.PitchVariationPlus,
		pitch_down: row.PitchVariationMinus,
		min_distance: row.MinDistance,
		max_distance: row.DistanceCutoff
	};
};

const get_creature_uses = async (sound_data_id) => {
	const row = sound_data_id ? await db2.CreatureSoundData.getRow(sound_data_id) : null;
	if (!row)
		return [];

	const uses = CREATURE_SOUNDS.flatMap(({ column, use, get_event }) => [row[column]].flat().map((id, index) => ({ use, id, event: get_event?.(index) })));
	return [...uses.filter(({ id }) => files.has(id)), ...(footsteps.get(row.SoundFootstepID) ?? [])];
};

/**
 * Get the sounds of a creature, including what it says when players talk to it.
 * @param {number} display_id
 * @returns {Promise<SoundUse[]>}
 */
const get_creature_sounds = async (display_id) => {
	const display = await db2.CreatureDisplayInfo.getRow(display_id);
	if (!display)
		return [];

	const own = await get_creature_uses(display.SoundID);
	const voice = display.NPCSoundID ? await db2.NPCSounds.getRow(display.NPCSoundID) : null;

	return [
		...(own.length > 0 ? own : await get_creature_uses((await db2.CreatureModelData.getRow(display.ModelID))?.SoundID)),
		...(voice?.SoundID ?? []).map((id, index) => ({ use: VOICE_USES[index], id })).filter(({ id }) => files.has(id))
	];
};

const get_rows_of_model = async (table, file_data_id) => [...(await table.getAllRows()).values()].filter(row => row.FileDataID === file_data_id);

/**
 * Get the sounds of the creatures and objects which have a model, such as doors. This does not include
 * those of creatures which have other sounds than most with their model.
 * @param {number} file_data_id
 * @returns {Promise<SoundUse[]>}
 */
const get_model_sounds = async (file_data_id) => {
	const uses = [];
	for (const { SoundID } of await get_rows_of_model(db2.CreatureModelData, file_data_id))
		uses.push(...await get_creature_uses(SoundID));

	const display_ids = new Set((await get_rows_of_model(db2.GameObjectDisplayInfo, file_data_id)).map(row => row.ID));
	if (display_ids.size > 0) {
		for (const { GameObjectDisplayInfoID, EventIndex, SoundKitID } of (await db2.GameObjectDisplayInfoXSoundKit.getAllRows()).values()) {
			if (display_ids.has(GameObjectDisplayInfoID) && files.has(SoundKitID))
				uses.push({ use: OBJECT_USES[EventIndex], id: SoundKitID });
		}
	}

	return get_unique(uses);
};

module.exports = { FOOTSTEP_EVENT, PLACE_SOUNDS, WHOLE_BUILDING, initialize, areas, buildings, get_rooms, get_files, get_settings, get_creature_sounds, get_model_sounds };
