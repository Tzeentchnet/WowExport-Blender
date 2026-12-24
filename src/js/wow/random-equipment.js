/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

const DBItems = require('../db/caches/DBItems');
const DBItemList = require('../db/caches/DBItemList');
const DBItemModels = require('../db/caches/DBItemModels');
const DBItemCharTextures = require('../db/caches/DBItemCharTextures');
const DBItemDisplayInfoModelMatRes = require('../db/caches/DBItemDisplayInfoModelMatRes');
const { SHOULDER_SLOT_L, SHOULDER_SLOT_R, get_slot_id_for_inventory_type } = require('./EquipmentSlots');

const SLOT_BACK = 15;
const SLOT_MAIN_HAND = 16;
const SLOT_OFF_HAND = 17;
const SLOT_TABARD = 19;

// slots which are only visible with a model, rather than by changing the skin of the character.
const MODEL_SLOTS = new Set([1, SHOULDER_SLOT_L, SLOT_MAIN_HAND, SLOT_OFF_HAND]);

// inventory types which need both hands: bows, two-handed weapons, guns and crossbows.
const TWO_HANDED_TYPES = new Set([15, 17, 26]);

// tabards cover most of the chest, so they are only used occasionally.
const TABARD_CHANCE = 0.25;

// leftovers of development, which often have placeholder models. items without a name are
// skipped as well, since there is no way to tell.
const PATTERN_INTERNAL_NAME = /^(zz|OLD|Monster - )|\b(test|deprecated|unused|placeholder|DNT|DND|QA)\b/i;

// slot id -> items, built on first use.
let items_by_slot = null;

const is_visible = (item_id, slot_id) => {
	if (slot_id === SLOT_BACK)
		return DBItemDisplayInfoModelMatRes.getCloakTexture(DBItemModels.getDisplayId(item_id)) !== undefined;

	if (DBItemModels.getItemModels(item_id) !== null)
		return true;

	return !MODEL_SLOTS.has(slot_id) && DBItemCharTextures.getItemTextures(item_id) !== null;
};

const get_items_by_slot = () => {
	if (items_by_slot !== null)
		return items_by_slot;

	items_by_slot = new Map();
	for (const item of DBItemList.getItems()) {
		const slot_id = get_slot_id_for_inventory_type(item.inventoryType);
		if (slot_id === null || item.isUnknown || PATTERN_INTERNAL_NAME.test(item.name))
			continue;

		// items which are not in the cache cannot be shown in the list of equipment.
		if (DBItems.getItemById(item.id) === null || !is_visible(item.id, slot_id))
			continue;

		if (!items_by_slot.has(slot_id))
			items_by_slot.set(slot_id, []);

		items_by_slot.get(slot_id).push(item);
	}

	return items_by_slot;
};

/**
 * Pick a random item for each slot that is visible on a character.
 * @returns {object} item ids by slot id.
 */
const get_random_equipment = () => {
	const equipment = {};
	let is_two_handed = false;

	for (const [slot_id, items] of get_items_by_slot()) {
		if (slot_id === SLOT_TABARD && Math.random() >= TABARD_CHANCE)
			continue;

		const item = items[Math.floor(Math.random() * items.length)];
		equipment[slot_id] = item.id;

		if (slot_id === SHOULDER_SLOT_L)
			equipment[SHOULDER_SLOT_R] = item.id;
		else if (slot_id === SLOT_MAIN_HAND)
			is_two_handed = TWO_HANDED_TYPES.has(item.inventoryType);
	}

	if (is_two_handed)
		delete equipment[SLOT_OFF_HAND];

	return equipment;
};

module.exports = { get_random_equipment };
