/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const log = require('../../log');
const db2 = require('../../casc/db2');

// SourceTypeEnum. Their names in the language of the game are BATTLE_PET_SOURCE_1 and so on in
// GlobalStrings, which are used for mounts as well.
const SOURCES = [
	'drop',
	'quest',
	'vendor',
	'profession',
	'pet_battle',
	'achievement',
	'world_event',
	'promotion',
	'trading_card_game',
	'in_game_shop',
	'discovery',
	'trading_post'
];

// PetTypeEnum, with names in BATTLE_PET_NAME_1 and so on.
const PET_FAMILIES = ['humanoid', 'dragonkin', 'flying', 'undead', 'critter', 'magic', 'elemental', 'beast', 'aquatic', 'mechanical'];

// bits of MountType.Type. Mounts without any of them can only be used on the ground.
const MOUNT_TYPE_GROUND = 'ground';
const MOUNT_TYPES = ['flying', 'aquatic', 'skyriding', 'ride_along'];

const PET_FLAG_HIDE_FROM_JOURNAL = 0x20;

// how the developers mark what is not meant to be seen by players.
const UNFINISHED_PATTERN = /[[(](DND|DNT|PH)[\])]/i;

/**
 * A mount or pet. This has what is needed to use it in place of a creature from DBCreatureList.
 * @typedef {object} MountOrPet
 * @property {'mount'|'pet'} kind
 * @property {number} id - Only unique for its kind, and not the ID of a creature
 * @property {string} name
 * @property {number} displayID - The look that it usually has
 * @property {number[]} display_ids - All looks, starting with the usual one
 * @property {number[]} always_items
 * @property {string|undefined} source - One of SOURCES
 * @property {string} source_text - Where it comes from, with a line for each detail
 * @property {string} description
 * @property {string[]|undefined} mount_types - MOUNT_TYPE_GROUND, or some of MOUNT_TYPES
 * @property {string|undefined} pet_family - One of PET_FAMILIES
 * @property {boolean} is_hidden - Whether players never see it in their collection
 */

/** @type {Map<number, MountOrPet>} */
const mounts = new Map();

/** @type {Map<number, MountOrPet>} */
const pets = new Map();

let is_initialized = false;

/**
 * Get text of the game without its formatting.
 * @param {string} [text]
 * @returns {string}
 */
const get_plain_text = (text = '') => {
	return text
		.replaceAll('|n', '\n')
		.split(/\r?\n/)

		// these are prices, which make no sense without the icon of what has to be paid.
		.filter(line => !/\|T.*?\|t/.test(line))
		.map(line => line
			.replace(/\|c(n[^:|]*:|[0-9a-f]{8})/gi, '')
			.replace(/\|H.*?\|h(.*?)\|h/g, '$1')
			.replaceAll('|r', '')
			.trim())
		.filter(line => line.length > 0)
		.join('\n');
};

const group_by = (rows, key) => {
	const groups = new Map();
	for (const row of rows) {
		const group = groups.get(row[key]);
		if (group)
			group.push(row);
		else
			groups.set(row[key], [row]);
	}

	return groups;
};

const create_entry = (kind, id, name, display_ids, row) => ({
	kind,
	id,
	name,
	displayID: display_ids[0],
	display_ids,
	always_items: [],
	source: SOURCES[row.SourceTypeEnum],
	source_text: get_plain_text(row.SourceText_lang),
	description: get_plain_text(row.Description_lang),
	is_hidden: UNFINISHED_PATTERN.test(name)
});

const get_mount_types = (bits) => {
	if (bits === undefined)
		return undefined;

	const types = MOUNT_TYPES.filter((_, index) => bits & (1 << index));
	return types.length > 0 ? types : [MOUNT_TYPE_GROUND];
};

const load_mounts = async () => {
	const types = await db2.MountType.getAllRows();
	const displays = group_by((await db2.MountXDisplay.getAllRows()).values(), 'MountID');

	for (const [id, row] of await db2.Mount.getAllRows()) {
		// further looks depend on something like the class of the player, so start with those that do not.
		const looks = displays.get(id) ?? [];
		const sorted = [...looks.filter(look => !look.PlayerConditionID), ...looks.filter(look => look.PlayerConditionID)];
		const display_ids = [...new Set(sorted.map(look => look.CreatureDisplayInfoID))].filter(display_id => display_id > 0);

		if (!row.Name_lang || display_ids.length === 0)
			continue;

		mounts.set(id, {
			...create_entry('mount', id, row.Name_lang, display_ids, row),
			mount_types: get_mount_types(types.get(row.MountTypeID)?.Type)
		});
	}
};

const load_pets = async () => {
	const overrides = group_by((await db2.BattlePetDisplayOverride.getAllRows()).values(), 'BattlePetSpeciesID');

	for (const [id, row] of await db2.BattlePetSpecies.getAllRows()) {
		const creature = await db2.Creature.getRow(row.CreatureID);
		if (!creature?.Name_lang)
			continue;

		const looks = [...creature.DisplayID, ...(overrides.get(id) ?? []).map(look => look.CreatureDisplayInfoID)];
		const display_ids = [...new Set(looks)].filter(display_id => display_id > 0);
		if (display_ids.length === 0)
			continue;

		const entry = create_entry('pet', id, creature.Name_lang, display_ids, row);
		pets.set(id, {
			...entry,
			always_items: creature.AlwaysItem?.filter(item_id => item_id > 0) ?? [],
			pet_family: PET_FAMILIES[row.PetTypeEnum],
			is_hidden: entry.is_hidden || (row.Flags & PET_FLAG_HIDE_FROM_JOURNAL) !== 0
		});
	}
};

/**
 * Load the mounts and pets which players can collect.
 */
const initialize_mounts_and_pets = async () => {
	if (is_initialized)
		return;

	log.write('Loading mounts and pets...');

	await load_mounts();
	await load_pets();

	log.write('Loaded %d mounts and %d pets', mounts.size, pets.size);
	is_initialized = true;
};

/** @returns {Map<number, MountOrPet>} */
const get_all_mounts = () => mounts;

/** @returns {Map<number, MountOrPet>} */
const get_all_pets = () => pets;

module.exports = {
	SOURCES,
	PET_FAMILIES,
	MOUNT_TYPES: [MOUNT_TYPE_GROUND, ...MOUNT_TYPES],
	get_plain_text,
	initialize_mounts_and_pets,
	get_all_mounts,
	get_all_pets
};
