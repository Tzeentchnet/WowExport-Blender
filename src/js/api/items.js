/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// Items that characters can wear, on their own or as a set of armor. Sets are referred to as
// set:ID, as their IDs are not those of items.
const DBItems = require('../db/caches/DBItems');
const DBItemModels = require('../db/caches/DBItemModels');
const DBItemCharTextures = require('../db/caches/DBItemCharTextures');
const DBArmorSets = require('../db/caches/DBArmorSets');
const ITEM_QUALITIES = require('../wow/item-qualities');
const { is_visible } = require('../wow/random-equipment');
const { EQUIPMENT_SLOTS, SHOULDER_SLOT_L, SHOULDER_SLOT_R, get_slot_name } = require('../wow/EquipmentSlots');
const ApiError = require('./api-error');
const { get_page_params } = require('./params');
const { search, suggest, get_page } = require('./search');
const { get_game } = require('./game');

const SET_PATTERN = /^set:(\d+)$/i;

const SLOT_MAIN_HAND = 16;
const SLOT_OFF_HAND = 17;

const ITEM_CLASS_WEAPON = 2;

// both shoulders are a single slot for items, but characters can wear a different one on each.
const ITEM_SLOTS = [...new Set(EQUIPMENT_SLOTS.filter(slot => slot.name !== 'Neck').map(slot => slot.filter_name ?? slot.name))];

const MAX_LISTED_ITEMS = 20;

let loaded_game = null;

/** @type {Map<string, object[]>} */
let items_by_name = new Map();

/**
 * Load the data tables which are needed for items.
 * @param {{ on_progress: function }} context
 */
const load_data = async (context) => {
	const game = get_game();
	if (loaded_game === game)
		return;

	context.on_progress({ message: 'Loading items...' });
	await DBItems.ensureInitialized();
	await DBItemModels.ensureInitialized();
	await DBItemCharTextures.ensureInitialized();

	context.on_progress({ message: 'Loading sets of armor...' });
	await DBArmorSets.ensureInitialized();

	items_by_name = Map.groupBy([...DBItems.getAllItems()].filter(item => !item.isUnknown && is_wearable(item)), item => item.name.toLowerCase());
	loaded_game = game;
};

const is_wearable = (item) => {
	const slot_id = DBItems.getItemSlotId(item.id);
	return slot_id !== null && is_visible(item.id, slot_id);
};

const get_item_slot_name = (item) => {
	const slot_id = DBItems.getItemSlotId(item.id);
	return EQUIPMENT_SLOTS.find(slot => slot.id === slot_id).filter_name ?? get_slot_name(slot_id);
};

/**
 * Get the slots that an item can be worn in, starting with the usual one.
 * @param {object} item
 * @returns {number[]}
 */
const get_possible_slots = (item) => {
	const slot_id = DBItems.getItemSlotId(item.id);
	if (slot_id === SHOULDER_SLOT_L)
		return [SHOULDER_SLOT_L, SHOULDER_SLOT_R];

	if (item.classID === ITEM_CLASS_WEAPON)
		return slot_id === SLOT_OFF_HAND ? [SLOT_OFF_HAND, SLOT_MAIN_HAND] : [SLOT_MAIN_HAND, SLOT_OFF_HAND];

	return [slot_id];
};

const describe_item = (item) => {
	const versions = DBItemModels.getItemModifiers(item.id);

	return {
		item: item.id,
		name: item.name,
		slot: get_item_slot_name(item),
		quality: ITEM_QUALITIES.find(quality => quality.id === item.quality)?.label,
		versions: versions.length > 1 ? versions : undefined
	};
};

const describe_set = ({ id, name, group, version, slots }) => ({ set: 'set:' + id, name, version, from: group, slots: slots.size });

/**
 * Find an item that characters can wear.
 * @param {string|number} reference - ID or name
 * @returns {object}
 */
const find_item = (reference) => {
	const item = DBItems.getItemById(Number(reference));
	if (item !== null) {
		if (DBItems.getItemSlotId(item.id) === null)
			throw new ApiError('INVALID', item.name + ' is not something that characters can wear.');

		return item;
	}

	const name = String(reference).trim();
	const matches = items_by_name.get(name.toLowerCase()) ?? [];

	if (matches.length === 0) {
		const suggestions = typeof reference === 'number' ? [] : suggest(items_by_name.keys(), name).map(key => items_by_name.get(key)[0].name);
		throw new ApiError('NOT_FOUND', 'There is no item ' + reference + ' that characters can wear, use search_items to find it.', suggestions.length > 0 ? { suggestions } : {});
	}

	// it does not matter which one is used if they all look the same.
	if (new Set(matches.map(item => DBItemModels.getDisplayId(item.id))).size > 1)
		throw new ApiError('AMBIGUOUS', 'There are several items named ' + reference + ', use the ID of one of them.', { items: get_page(matches, { limit: MAX_LISTED_ITEMS }, describe_item) });

	return matches[0];
};

/**
 * Find a set of armor.
 * @param {string|number} reference
 * @returns {ArmorSet|undefined} Undefined if the reference is not one of a set
 */
const find_set = (reference) => {
	const match = String(reference).trim().match(SET_PATTERN);
	if (match === null)
		return undefined;

	const set = DBArmorSets.get_all_sets().get(Number(match[1]));
	if (set === undefined)
		throw new ApiError('NOT_FOUND', 'There is no set of armor with the ID ' + match[1] + ', use search_items to find it.');

	return set;
};

const search_items = {
	title: 'Search items',
	description: 'Find armor, weapons and sets of armor that characters can wear, by words in their name. This is for export_characters, which gets them by their ID, such as 19019 for an item and set:901 for a set. The name is in the language of the game that is open. Items can have several versions which look different, where the first one is used by default. Files of the models of items are found with search_models.',
	params: {
		type: 'object',
		properties: {
			query: { type: 'string', minLength: 1, description: 'Words which all have to be in the name, such as "judgment crown". For sets, they can also be where it is from, such as "blackwing lair".' },
			slot: { type: 'string', enum: ITEM_SLOTS, description: 'Only find items for this slot, and no sets.' },
			...get_page_params(25, 500)
		},
		required: ['query']
	},

	run: async (params, context) => {
		get_game();
		await load_data(context);

		const items = [...items_by_name.values()].flat().filter(item => params.slot === undefined || get_item_slot_name(item) === params.slot);
		const sets = params.slot === undefined ? DBArmorSets.get_all_sets().values() : [];

		return {
			items: get_page(search(items, params.query, item => item.name), params, describe_item),
			sets: get_page(search(sets, params.query, set => [set.name, set.group, set.version].join(' '), set => set.name), params, describe_set)
		};
	}
};

module.exports = { load_data, find_item, find_set, describe_set, get_possible_slots, operations: { search_items } };
