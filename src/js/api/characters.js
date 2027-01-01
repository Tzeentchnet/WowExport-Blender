/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// Characters which look like those of players: random ones, those that somebody describes, and
// those that the user has saved. NPCs are made in the same way, see creatures.js.
const core = require('../core');
const db2 = require('../casc/db2');
const ExportHelper = require('../casc/export-helper');
const M2Exporter = require('../3D/exporters/M2Exporter');
const DBArmorSets = require('../db/caches/DBArmorSets');
const DBCharacterCustomization = require('../db/caches/DBCharacterCustomization');
const DBCustomizationRequirements = require('../db/caches/DBCustomizationRequirements');
const DBGuildTabard = require('../db/caches/DBGuildTabard');
const DBItems = require('../db/caches/DBItems');
const DBItemGeosets = require('../db/caches/DBItemGeosets');
const DBItemList = require('../db/caches/DBItemList');
const DBItemModels = require('../db/caches/DBItemModels');
const character_model = require('../ui/character-model');
const saved_characters = require('../ui/saved-characters');
const model_utils = require('../ui/model-viewer-utils');
const { EQUIPMENT_SLOTS, SHOULDER_SLOT_L, SHOULDER_SLOT_R, get_slot_name } = require('../wow/EquipmentSlots');
const { ALL_CLASSES, get_class_mask } = require('../wow/player-masks');
const { get_random_appearance } = require('../wow/random-appearance');
const { get_random_equipment, get_random_armor, get_random_weapons } = require('../wow/random-equipment');
const { create_shuffle, create_random, create_seed } = require('../wow/seeded-random');
const ApiError = require('./api-error');
const { get_page_params } = require('./params');
const { suggest, get_page } = require('./search');
const { get_game } = require('./game');
const { MODEL_EXPORT_PARAMS, CONTENTS_DESCRIPTION, export_items, get_export_options } = require('./export-session');
const items_api = require('./items');
const pictures = require('./pictures');
const { read_model } = require('./models');

const SEXES = ['male', 'female'];

const SLOT_MAIN_HAND = 16;
const SLOT_OFF_HAND = 17;

const VISIBLE_SLOTS = EQUIPMENT_SLOTS.filter(slot => slot.name !== 'Neck');
const SLOT_NAMES = VISIBLE_SLOTS.map(slot => slot.name);

// options can have more than a hundred choices.
const MAX_LISTED_CHOICES = 200;

const NUMBER_OR_NAME = ['string', 'integer'];

const CHARACTER_PARAMS = {
	race: { type: NUMBER_OR_NAME, minLength: 1, description: 'Name or ID of its race, see describe_characters. If left out, any race of players which can have the class.' },
	sex: { type: 'string', enum: SEXES, description: 'Any if left out.' },
	class: { type: NUMBER_OR_NAME, minLength: 1, description: 'Name or ID of its class, which random equipment fits to. Only death knights and demon hunters also look different.' },
	customization: {
		type: 'array',
		minItems: 1,
		items: {
			type: 'object',
			properties: {
				option: { type: NUMBER_OR_NAME, minLength: 1, description: 'Name or ID of an option, such as Hair Style.' },
				choice: { type: NUMBER_OR_NAME, minLength: 1, description: 'Name or ID of one of its choices, such as Ponytail.' }
			},
			required: ['option', 'choice']
		},
		description: 'What to choose for its appearance, with options from describe_characters. This requires race and sex. All other options are random.'
	},
	equipment: {
		type: 'array',
		minItems: 1,
		items: {
			type: [...NUMBER_OR_NAME, 'object'],
			minLength: 1,
			properties: {
				item: { type: NUMBER_OR_NAME, minLength: 1, description: 'ID or name of the item.' },
				slot: { type: 'string', enum: SLOT_NAMES, description: 'Only for weapons and shoulders, which can be worn on either side.' },
				version: { type: 'integer', minimum: 0, description: 'One of its versions from search_items.' }
			},
			required: ['item']
		},
		description: 'What it wears, with items and sets of armor from search_items: [19019, "set:901", { "item": 19019, "slot": "Off-hand" }].'
	},
	other_equipment: { type: 'string', enum: ['RANDOM', 'NONE'], description: 'What it wears where equipment has nothing. RANDOM is a set of armor, unless equipment has one, and weapons that fit to it. This is the default, but not for saved characters.' },
	empty_slots: { type: 'array', items: { type: 'string', enum: SLOT_NAMES }, description: 'Where it wears nothing, such as Head to see its face.' },
	seed: { type: 'integer', minimum: 0, description: 'Number of a random character from an earlier result. With the same parameters, this creates the same one again.' },
	saved_character: { type: 'string', minLength: 1, description: 'Name of a character that the user saved in the application, see list_saved_characters. It can have other customization and equipment, but not another race, sex or seed.' },
	name: { type: 'string', minLength: 1, description: 'What to call it, which is also the name of its file.' }
};

const CHARACTER_SCHEMA = { type: 'object', properties: CHARACTER_PARAMS };

const RANDOM_NOTE = 'Everything that is left out is random, and part of the result along with a seed.';

const LOAD_STEPS = 3;

let loaded_game = null;
let classes = [];

/** @type {Map<number, Set<string>>} */
let race_names_by_class = new Map();

/**
 * Load the data tables which are needed for characters.
 * @param {{ on_progress: function }} context
 */
const load_data = async (context) => {
	const game = get_game();
	if (loaded_game === game)
		return;

	const load = async (message, ...tables) => {
		context.on_progress({ message });
		await core.progressLoadingScreen(message);

		for (const table of tables)
			await table.ensureInitialized();
	};

	// this also keeps the user from opening a tab which loads the same.
	core.showLoadingScreen(LOAD_STEPS);

	try {
		await load('Loading races and customizations...', DBCharacterCustomization, DBCustomizationRequirements);
		await load('Loading looks of items...', DBItemGeosets, DBGuildTabard);
		await load('Loading items...');
		await items_api.load_data(context);
	} finally {
		core.hideLoadingScreen();
	}

	const rows = await db2.ChrClasses.getAllRows();
	classes = [...rows].filter(([id]) => (get_class_mask(id) & ALL_CLASSES) !== 0).map(([id, row]) => ({ id, name: row.Name_lang }));

	// races which belong to several factions have an ID for each of them, but only one is used here.
	const get_race_name = id => DBCharacterCustomization.get_chr_race_map().get(id)?.name;
	const combinations = [...(await db2.CharBaseInfo.getAllRows()).values()];
	race_names_by_class = new Map(classes.map(({ id }) => [id, new Set(combinations.filter(row => row.ClassID === id).map(row => get_race_name(row.RaceID)))]));
	loaded_game = game;
};

/**
 * Find something by its name or ID. Names are tried first, as some of them are numbers.
 * @param {Array<{ id: number, name: string }>} list
 * @param {string|number} reference
 * @param {string} kind - What to call it in errors, such as race
 * @param {string} [owner] - What has it, which is also only for errors
 * @returns {object}
 */
const find_entry = (list, reference, kind, owner = 'The game') => {
	const name = String(reference).trim().toLowerCase();
	const matches = typeof reference === 'string' ? list.filter(entry => entry.name.toLowerCase() === name) : [];
	if (matches.length > 1)
		throw new ApiError('AMBIGUOUS', owner + ' has more than one ' + kind + ' named ' + reference + ', use the ID of one of them.', { [kind]: matches.map(({ id, name }) => ({ id, name })) });

	const match = matches[0] ?? list.find(entry => String(entry.id) === name);
	if (match === undefined) {
		const names = list.map(entry => entry.name);
		const suggestions = suggest(new Set(names), name);
		throw new ApiError('NOT_FOUND', owner + ' has no ' + kind + ' ' + reference + '.', suggestions.length > 0 ? { suggestions } : { [kind]: get_page(names, { limit: MAX_LISTED_CHOICES }) });
	}

	return match;
};

const get_races = () => DBCharacterCustomization.get_distinct_races().sort((a, b) => a.isNPCRace - b.isNPCRace || a.name.localeCompare(b.name));

const find_race = (reference) => {
	// some races have the same name and models, but belong to another faction.
	const race = DBCharacterCustomization.get_chr_race_map().get(Number(reference));
	if (race !== undefined && DBCharacterCustomization.get_race_models(race.id) !== undefined)
		return race;

	const races = get_races();
	const playable = races.filter(race => !race.isNPCRace);
	const names = new Set(playable.map(race => race.name));
	return find_entry([...playable, ...races.filter(race => race.isNPCRace && !names.has(race.name))], reference, 'race');
};

const get_choices = (option_id) => (DBCharacterCustomization.get_choices_for_option(option_id) ?? []).map(({ id, label, ...colors }) => ({ id, name: label, color: format_color(colors) }));

// a few options have a single choice, so there is nothing to choose.
const get_options = (model_id) => (DBCharacterCustomization.get_options_for_model(model_id) ?? [])
	.map(({ id, label }) => ({ id, name: label }))
	.filter(({ id }) => get_choices(id).length > 1);

const format_color = ({ swatch_color_0, swatch_color_1 }) => {
	const colors = [swatch_color_0, swatch_color_1].filter(color => color !== 0);
	return colors.map(color => '#' + (color & 0xFFFFFF).toString(16).padStart(6, '0')).join(' and ') || undefined;
};

const describe_choices = (model_id, choices) => {
	const options = new Map(get_options(model_id).map(option => [option.id, option]));

	return choices.flatMap(({ optionID, choiceID }) => {
		const all = get_choices(optionID);
		const choice = all.find(({ id }) => id === choiceID);
		if (!options.has(optionID) || choice === undefined)
			return [];

		// so that it can be used as a parameter.
		const is_unique = all.filter(({ name }) => name === choice.name).length === 1;
		return [{ option: options.get(optionID).name, choice: is_unique ? choice.name : choice.id, color: choice.color }];
	});
};

const describe_equipment = ({ name: slot }, { item_id, modifier_id }) => {
	const versions = DBItemModels.getItemModifiers(item_id);
	return { slot, item: item_id, name: DBItems.getItemById(item_id)?.name, version: versions.length > 1 ? modifier_id ?? versions[0] : undefined };
};

/**
 * Get the choices which the caller has made.
 * @param {number} model_id
 * @param {Array<{ option: string|number, choice: string|number }>} customization
 * @param {string} owner - What to call the character in errors
 * @returns {Array<{ optionID: number, choiceID: number }>}
 */
const find_choices = (model_id, customization, owner) => {
	const choices = new Map();
	for (const { option, choice } of customization) {
		const { id, name } = find_entry(get_options(model_id), option, 'option', owner);
		if (choices.has(id))
			throw new ApiError('INVALID', 'customization has the option ' + name + ' more than once.');

		choices.set(id, find_entry(get_choices(id), choice, 'choice', name).id);
	}

	return [...choices].map(([optionID, choiceID]) => ({ optionID, choiceID }));
};

/**
 * Get what a race shows of a set of armor.
 * @param {Map<number, { item_id: number, modifier_id: number }>} items - By slot, with the same item for both shoulders
 * @param {object} race
 * @returns {Array<[number, { item_id: number, modifier_id: number }]>}
 */
const get_visible_armor = (items, race) => [...items]
	.filter(([slot_id]) => !race.hidden_slots.includes(slot_id))
	.flatMap(([slot_id, item]) => slot_id === SHOULDER_SLOT_L ? [[SHOULDER_SLOT_L, item], [SHOULDER_SLOT_R, item]] : [[slot_id, item]]);

/**
 * Get the items which the caller has chosen.
 * @param {Array<string|number|{ item: string|number, slot?: string, version?: number }>} equipment
 * @param {object} race
 * @returns {Promise<{ items: Map<number, { item_id: number, modifier_id?: number }>, classes: number, has_set: boolean }>}
 */
const find_equipment = async (equipment, race) => {
	const entries = equipment.map(entry => typeof entry === 'object' ? entry : { item: entry });
	const armor = new Map();
	const items = new Map();
	let classes = ALL_CLASSES;
	let has_set = false;

	for (const { item: reference, slot, version } of entries) {
		const set = items_api.find_set(reference);
		if (set !== undefined) {
			if (slot !== undefined || version !== undefined)
				throw new ApiError('INVALID', 'slot and version are only for single items, and not for sets of armor such as ' + set.name + '.');

			for (const [slot_id, item] of get_visible_armor(await DBArmorSets.get_items(set, race.playable_bit), race))
				armor.set(slot_id, item);

			classes &= set.classes;
			has_set = true;
			continue;
		}

		const item = items_api.find_item(reference);
		const versions = DBItemModels.getItemModifiers(item.id);
		if (version !== undefined && !versions.includes(version))
			throw new ApiError('INVALID', item.name + ' does not have the version ' + version + '.', { versions });

		const possible_slots = DBItems.getItemSlots(item.id);
		const slot_id = VISIBLE_SLOTS.find(({ name }) => name === slot)?.id;
		if (slot_id !== undefined && !possible_slots.includes(slot_id))
			throw new ApiError('INVALID', item.name + ' cannot be worn in the slot ' + slot + ', only in ' + possible_slots.map(get_slot_name).join(' and ') + '.');

		// weapons go to the hand that is free, and shoulders to both sides unless one is chosen.
		let slot_ids = slot_id === undefined ? possible_slots.filter(id => !items.has(id)) : [slot_id];
		if (possible_slots[0] !== SHOULDER_SLOT_L)
			slot_ids = slot_ids.slice(0, 1);

		if (slot_ids.length === 0 || slot_ids.some(id => items.has(id)))
			throw new ApiError('INVALID', 'There is no slot left for ' + item.name + ', as something else in equipment is worn in ' + possible_slots.map(get_slot_name).join(' and ') + '.');

		for (const id of slot_ids)
			items.set(id, { item_id: item.id, modifier_id: version });
	}

	return { items: new Map([...armor, ...items]), classes, has_set };
};

/**
 * Add random equipment for slots which do not have any.
 * @param {number} seed
 * @param {Map<number, { item_id: number, modifier_id?: number }>} items - mutated
 * @param {object} options
 * @param {object} options.race
 * @param {number} options.classes - Bits of the classes which it has to fit to
 * @param {boolean} options.has_set
 * @returns {Promise<ArmorSet|undefined>} the set of armor that was used
 */
const add_random_equipment = async (seed, items, { race, classes, has_set }) => {
	const shuffle = create_shuffle(seed);
	const add_item = (slot_id, item) => {
		if (!items.has(slot_id))
			items.set(slot_id, item);
	};

	const has_weapon = items.has(SLOT_MAIN_HAND) || items.has(SLOT_OFF_HAND);
	const armor = has_set ? null : await get_random_armor(shuffle, race.playable_bit, classes);

	if (!has_set && armor === null) {
		// Classic versions of the game do not have sets with all of their items.
		await DBItemList.ensureInitialized();

		for (const [key, item_id] of Object.entries(get_random_equipment(create_random(seed)))) {
			const slot_id = Number(key);
			if (!has_weapon || (slot_id !== SLOT_MAIN_HAND && slot_id !== SLOT_OFF_HAND))
				add_item(slot_id, { item_id });
		}

		return undefined;
	}

	if (armor !== null) {
		for (const [slot_id, item] of get_visible_armor(armor.items, race))
			add_item(slot_id, item);
	}

	if (!has_weapon) {
		for (const [slot_id, item] of await get_random_weapons(shuffle, classes & (armor?.set.classes ?? ALL_CLASSES)))
			add_item(slot_id, item);
	}

	return armor?.set;
};

const get_model_sex = (race_id, model_id) => {
	for (const [sex, id] of DBCharacterCustomization.get_race_models(race_id) ?? []) {
		if (id === model_id)
			return sex;
	}

	return undefined;
};

/**
 * Get the characters which the user has saved, with what to call them. This is their name,
 * unless there are several with the same one.
 * @returns {Promise<Array<{ name: string, id: string, file_name: string, reference: string }>>}
 */
const get_saved_characters = async () => {
	const entries = await saved_characters.list();
	const counts = Map.groupBy(entries, entry => entry.name.toLowerCase());
	return entries.map(entry => ({ ...entry, reference: counts.get(entry.name.toLowerCase()).length > 1 ? entry.name + '-' + entry.id : entry.name }));
};

const read_saved_character = async ({ reference, file_name }) => {
	try {
		return await saved_characters.read(file_name);
	} catch (e) {
		throw new ApiError('FAILED', 'The file of ' + reference + ' could not be read: ' + e.message);
	}
};

const describe_saved_character = async (entry) => {
	const { reference } = entry;
	let race_id, model_id;

	try {
		({ race_id, model_id } = await read_saved_character(entry));
	} catch (e) {
		// others can still be used.
		return { saved_character: reference, error: e.message };
	}

	return {
		saved_character: reference,
		race: DBCharacterCustomization.get_chr_race_map().get(race_id)?.name,
		sex: SEXES[get_model_sex(race_id, model_id)]
	};
};

const find_saved_character = async (reference) => {
	const entries = await get_saved_characters();
	const name = reference.trim().toLowerCase();
	const matches = entries.filter(entry => entry.name.toLowerCase() === name || (entry.name + '-' + entry.id).toLowerCase() === name);

	if (matches.length === 0)
		throw new ApiError('NOT_FOUND', 'The user has not saved a character named ' + reference + '.', { saved_characters: get_page(entries, { limit: MAX_LISTED_CHOICES }, entry => entry.reference) });

	if (matches.length > 1)
		throw new ApiError('AMBIGUOUS', 'The user has saved several characters named ' + reference + '.', { saved_characters: await Promise.all(matches.map(describe_saved_character)) });

	const [{ reference: own_reference }] = matches;
	const data = await read_saved_character(matches[0]);
	const race = DBCharacterCustomization.get_chr_race_map().get(data.race_id);
	const sex = get_model_sex(data.race_id, data.model_id);
	if (race === undefined || sex === undefined)
		throw new ApiError('FAILED', own_reference + ' has a race which is not part of this version of the game.');

	const items = new Map(Object.entries(data.equipment).map(([slot, item_id]) => [Number(slot), { item_id, modifier_id: data.equipment_skins[slot] }]));
	return { name: own_reference, race, sex, model_id: data.model_id, choices: data.choices, items, guild_tabard: data.guild_tabard, geosets: data.geosets };
};

const get_random_race = (shuffle, player_class) => {
	const races = shuffle('race', get_races().filter(race => !race.isNPCRace));
	return races.find(race => player_class === undefined || race_names_by_class.get(player_class.id).has(race.name)) ?? races[0];
};

/**
 * Get race and sex of a new character, and what the caller has chosen of its appearance.
 * @param {object} params
 * @param {number} seed
 * @param {object} [player_class] - What a random race has to be able to be
 */
const create_basis = ({ race: race_reference, sex: sex_name, customization }, seed, player_class) => {
	const shuffle = create_shuffle(seed);
	const race = race_reference === undefined ? get_random_race(shuffle, player_class) : find_race(race_reference);
	const models = DBCharacterCustomization.get_race_models(race.id);

	const sexes = [...models.keys()].filter(sex => sex_name === undefined || SEXES[sex] === sex_name);
	if (sexes.length === 0)
		throw new ApiError('INVALID', race.name + ' can only be ' + [...models.keys()].map(sex => SEXES[sex]).join(' or ') + '.');

	// options have the same name for both, but not the same choices.
	if (customization !== undefined && (race_reference === undefined || (sex_name === undefined && new Set(models.values()).size > 1)))
		throw new ApiError('INVALID', 'customization requires race and sex, as each of them has other choices.');

	const [sex] = shuffle('sex', sexes, sex => sex);
	return { race, sex, model_id: models.get(sex), choices: [], items: new Map() };
};

/**
 * Put together a character.
 * @param {object} params - see CHARACTER_PARAMS
 * @returns {Promise<{ look: CharacterLook, name: string, file: string, details: object }>}
 */
const create_character = async (params) => {
	const is_saved = params.saved_character !== undefined;
	const conflicting = is_saved ? ['race', 'sex', 'seed', 'other_equipment'].filter(key => params[key] !== undefined) : [];
	if (conflicting.length > 0)
		throw new ApiError('INVALID', conflicting.join(' and ') + ' cannot be used along with saved_character.');

	const seed = is_saved ? undefined : params.seed ?? create_seed();
	const chosen_class = params.class === undefined ? undefined : find_entry(classes, params.class, 'class');
	const basis = is_saved ? await find_saved_character(params.saved_character) : create_basis(params, seed, chosen_class);
	const { race, sex, model_id, guild_tabard, geosets } = basis;
	const title = race.name + ' ' + SEXES[sex];

	// what the caller has chosen is used in place of what was saved.
	const chosen = find_choices(model_id, params.customization ?? [], title);
	let choices = [...basis.choices.filter(choice => !chosen.some(({ optionID }) => optionID === choice.optionID)), ...chosen];

	// some choices are only for one class, which also has its own equipment.
	const player_class = chosen_class ?? classes.find(({ id }) => choices.some(({ choiceID }) => DBCustomizationRequirements.get_special_class(choiceID) === id));

	if (!is_saved)
		choices = get_random_appearance(create_shuffle(seed), { model_id, race_bit: race.playable_bit, class_id: player_class?.id }, choices);

	const equipment = await find_equipment(params.equipment ?? [], race);
	const items = new Map([...basis.items, ...equipment.items]);
	let armor;

	if (!is_saved && params.other_equipment !== 'NONE') {
		const class_mask = player_class ? get_class_mask(player_class.id) : equipment.classes;
		armor = await add_random_equipment(seed, items, { race, classes: class_mask, has_set: equipment.has_set });
	}

	for (const { id, name } of VISIBLE_SLOTS) {
		if (params.empty_slots?.includes(name))
			items.delete(id);
	}

	const get_values = key => Object.fromEntries([...items].filter(([, item]) => item[key] !== undefined).map(([slot_id, item]) => [slot_id, item[key]]));
	const look = {
		file_data_id: character_model.get_customized_model(choices, DBCharacterCustomization.get_model_file_data_id(model_id)),
		layout_id: DBCharacterCustomization.get_texture_layout_id(model_id),
		wearer: { race_id: race.id, sex, class_id: player_class?.id },
		customization_choices: choices,
		equipment: character_model.get_item_equipment(get_values('item_id'), get_values('modifier_id')),
		guild_tabard: { ...character_model.DEFAULT_GUILD_TABARD, ...guild_tabard },
		custom_geosets: geosets
	};

	const name = params.name?.trim() ?? basis.name ?? title;
	const file_name = params.name ?? basis.name ?? (title + ' ' + seed).replaceAll(' ', '_');

	return {
		look,
		name,
		// files whose names start with a dot are hidden on some systems, and have no extension if there is nothing else.
		file: 'characters/' + (ExportHelper.sanitizeFilename(file_name).replace(/^[\s.]+|\s+$/g, '') || 'character'),
		details: {
			race: race.name,
			sex: SEXES[sex],
			class: player_class?.name,
			seed,
			customization: describe_choices(model_id, choices),
			armor: armor && items_api.describe_set(armor),
			equipment: VISIBLE_SLOTS.filter(slot => items.has(slot.id)).map(slot => describe_equipment(slot, items.get(slot.id)))
		}
	};
};

/**
 * Export a character, or an NPC which looks like one.
 * @param {ExportSession} session
 * @param {CharacterLook} look
 * @param {string} file - without extension
 * @param {number} [scale]
 */
const export_look = async (session, look, file, scale) => {
	const { format, helper, export_paths, blend } = session;
	const out = session.claim(file + (format === 'RAW' ? '.m2' : model_utils.EXPORT_EXTENSIONS[format]));
	const { data } = await read_model(look.file_data_id);

	if (format === 'RAW') {
		await new M2Exporter(data, [], look.file_data_id).exportRaw(out, helper, []);
		await export_paths?.writeLine(out);
		return;
	}

	const gl_context = pictures.get_gl_context('Characters, and NPCs which look like them, can only be exported inside of the application.');
	const { exporter, dispose } = await character_model.create_exporter({ gl_context, data, look, format, scale });

	try {
		await character_model.export_character(exporter, out, format, helper, [], blend);
		await export_paths?.writeLine('M2_' + format + ':' + out);
	} finally {
		dispose();
	}
};

/**
 * Draw a character, or an NPC which looks like one.
 * @param {CharacterLook} look
 * @param {number} size
 * @returns {Promise<HTMLCanvasElement>}
 */
const draw_look = async (look, size) => {
	const character = await character_model.load_character(pictures.get_picture_context(), look);

	try {
		return await pictures.draw_m2(character, size);
	} finally {
		character.dispose();
	}
};

// what the caller knows a character by, as this is needed before it is put together.
const get_reference = ({ name, saved_character, race, sex }) => ({ character: name ?? saved_character ?? [race ?? 'Random', sex].filter(Boolean).join(' ') });

const describe_characters = {
	title: 'Describe characters',
	description: 'Find out what characters can look like. Without parameters, this returns all races and classes. With race and sex, it returns the options of their appearance along with all choices. Options with is_random being false are only part of characters if they are chosen. Choices with a class are only for it, and those with npc_only are not for players, but all of them can be used.',
	params: { type: 'object', properties: { race: { ...CHARACTER_PARAMS.race, description: 'Name or ID of a race.' }, sex: { ...CHARACTER_PARAMS.sex, description: 'Required along with race.' } } },

	run: async (params, context) => {
		get_game();
		await load_data(context);

		if (params.race === undefined)
			return { races: get_races().map(({ id, name, isNPCRace }) => ({ id, name, npc_only: isNPCRace || undefined })), classes };

		if (params.sex === undefined)
			throw new ApiError('INVALID', 'sex is required along with race, as each of them has other choices.');

		const { race, sex, model_id } = create_basis(params, 0);
		const default_options = new Set(DBCharacterCustomization.get_default_options());

		return {
			race: race.name,
			sex: SEXES[sex],
			options: get_options(model_id).map(({ id, name }) => ({
				id,
				name,
				is_random: default_options.has(id),
				choices: get_choices(id).map(choice => ({
					...choice,
					class: classes.find(({ id }) => id === DBCustomizationRequirements.get_special_class(choice.id))?.name,
					npc_only: DBCustomizationRequirements.is_npc_only(choice.id) || undefined
				}))
			}))
		};
	}
};

const list_saved_characters = {
	title: 'List saved characters',
	description: 'List the characters that the user saved in the application, which are those in My Characters. They can be used with preview_characters and export_characters.',
	params: { type: 'object', properties: get_page_params(50, 500) },

	run: async (params, context) => {
		get_game();
		await load_data(context);

		const { total, items } = get_page(await get_saved_characters(), params);
		return { directory: saved_characters.get_directory(), total, characters: await Promise.all(items.map(describe_saved_character)) };
	}
};

const preview_characters = {
	title: 'Look at characters',
	description: 'Get a picture of up to 16 characters which look like those of players, with their number and name below them. This is useful for choosing between random ones, as export_characters creates the same ones with their seed. ' + RANDOM_NOTE,
	params: {
		type: 'object',
		properties: { characters: { type: 'array', minItems: 1, maxItems: pictures.MAX_ITEMS, items: CHARACTER_SCHEMA } },
		required: ['characters']
	},

	run: async (params, context) => {
		get_game();
		await load_data(context);

		return await pictures.create_picture(params.characters, get_reference, context, async (item, size) => {
			const { look, name, details } = await create_character(item);
			return { image: await draw_look(look, size), name, details };
		});
	}
};

const export_characters = {
	title: 'Export characters',
	changes: 'files',
	description: 'Export characters which look like those of players: random ones, some that you describe, or those that the user saved. ' + RANDOM_NOTE + ' Each one is reported separately, so check which of them are ok and whether there are warnings. ' + CONTENTS_DESCRIPTION,
	params: {
		type: 'object',
		properties: {
			characters: { type: 'array', minItems: 1, maxItems: 100, items: CHARACTER_SCHEMA, description: 'Each of them can be empty, for a character that is completely random.' },
			...MODEL_EXPORT_PARAMS
		},
		required: ['characters', 'format']
	},

	run: async (params, context) => {
		get_game();
		await load_data(context);

		const report = await export_items(params, params.characters, get_reference, context, async (item, session) => {
			const { look, file, details } = await create_character(item);
			await export_look(session, look, file);
			return details;
		});

		return { ...report, ...get_export_options(params) };
	}
};

module.exports = { create_character, export_look, draw_look, operations: { describe_characters, list_saved_characters, preview_characters, export_characters } };
