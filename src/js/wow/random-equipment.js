/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const db2 = require('../casc/db2');
const DBItems = require('../db/caches/DBItems');
const DBArmorSets = require('../db/caches/DBArmorSets');
const DBItemList = require('../db/caches/DBItemList');
const DBItemModels = require('../db/caches/DBItemModels');
const DBItemCharTextures = require('../db/caches/DBItemCharTextures');
const DBItemDisplayInfoModelMatRes = require('../db/caches/DBItemDisplayInfoModelMatRes');
const { SHOULDER_SLOT_L, SHOULDER_SLOT_R, get_slot_id_for_inventory_type } = require('./EquipmentSlots');
const { get_allowed_classes } = require('./player-masks');

const SLOT_BACK = 15;
const SLOT_MAIN_HAND = 16;
const SLOT_OFF_HAND = 17;
const SLOT_TABARD = 19;

// slots which are only visible with a model, rather than by changing the skin of the character.
const MODEL_SLOTS = new Set([1, SHOULDER_SLOT_L, SLOT_MAIN_HAND, SLOT_OFF_HAND]);

// inventory types which need both hands: bows, two-handed weapons, guns and crossbows.
const TWO_HANDED_TYPES = new Set([15, 17, 26]);

const INVENTORY_TYPE_SHIELD = 14;

// slots which a complete set of armor has, others only some of them: head to feet without bracers.
const ARMOR_SLOTS = [1, SHOULDER_SLOT_L, 5, 6, 7, 8, 10];

const ITEM_CLASS_WEAPON = 2;

// skills which are needed for each kind of weapon. Tools and fishing poles do not need any.
const WEAPON_SKILLS = new Map([[0, 44], [1, 172], [2, 45], [3, 46], [4, 54], [5, 160], [6, 229], [7, 43], [8, 55], [9, 2152], [10, 136], [13, 473], [15, 173], [18, 226], [19, 228]]);
const SKILL_SHIELD = 433;

// hunters, rogues, death knights, monks and demon hunters, which often have the same weapon in both hands.
const TWIN_WEAPON_CLASSES = 0b101000101100;

// tabards cover most of the chest, so they are only used occasionally.
const TABARD_CHANCE = 0.25;

// leftovers of development, which often have placeholder models. items without a name are
// skipped as well, since there is no way to tell.
const PATTERN_INTERNAL_NAME = /^(zz|OLD|Monster - )|\b(test|deprecated|unused|placeholder|DNT|DND|QA)\b/i;

// slot id -> items, built on first use.
let items_by_slot = null;

// weapons and shields with the classes that can use them, built on first use.
let usable_items = null;

/**
 * Check whether an item can be seen on a character, which rings and some others can't.
 * @param {number} item_id
 * @param {number} slot_id
 * @returns {boolean}
 */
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
 * Pick a random item for each slot that is visible on a character. DBItemList has to be loaded.
 * @param {function(string|number): number} [random] - Called with what this is for, see create_random()
 * @returns {object} item ids by slot id.
 */
const get_random_equipment = (random = Math.random) => {
	const equipment = {};
	let is_two_handed = false;

	for (const [slot_id, items] of get_items_by_slot()) {
		if (slot_id === SLOT_TABARD && random('tabard') >= TABARD_CHANCE)
			continue;

		const item = items[Math.floor(random(slot_id) * items.length)];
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

/**
 * Get a random set of armor which covers all of the body.
 * @param {Shuffle} shuffle
 * @param {number} race_bit
 * @param {number} classes - Bits of the classes that have to be able to wear it, any of them is enough
 * @returns {Promise<{ set: ArmorSet, items: Map<number, { item_id: number, modifier_id: number }> }|null>}
 */
const get_random_armor = async (shuffle, race_bit, classes) => {
	const is_complete = slots => ARMOR_SLOTS.every(slot_id => slots.has(slot_id));
	const candidates = [...DBArmorSets.get_all_sets().values()].filter(set => (set.classes & classes) !== 0 && is_complete(set.slots) && !PATTERN_INTERNAL_NAME.test(set.name));

	for (const set of shuffle('armor', candidates)) {
		const items = await DBArmorSets.get_items(set, race_bit);
		if (is_complete(items) && ARMOR_SLOTS.every(slot_id => is_visible(items.get(slot_id).item_id, slot_id)))
			return { set, items };
	}

	return null;
};

const get_usable_items = async () => {
	if (usable_items !== null)
		return usable_items;

	const classes_by_skill = new Map();
	for (const row of (await db2.SkillRaceClassInfo.getAllRows()).values())
		classes_by_skill.set(row.SkillID, (classes_by_skill.get(row.SkillID) ?? 0) | get_allowed_classes(row.ClassMask));

	const weapons = [];
	const shields = [];

	for (const item of DBItems.getAllItems()) {
		if (item.isUnknown || PATTERN_INTERNAL_NAME.test(item.name))
			continue;

		if (item.inventoryType === INVENTORY_TYPE_SHIELD) {
			if (is_visible(item.id, SLOT_OFF_HAND))
				shields.push({ id: item.id, classes: classes_by_skill.get(SKILL_SHIELD) ?? 0 });
		} else if (item.classID === ITEM_CLASS_WEAPON && WEAPON_SKILLS.has(item.subclassID) && DBItems.getItemSlotId(item.id) === SLOT_MAIN_HAND) {
			if (is_visible(item.id, SLOT_MAIN_HAND))
				weapons.push({ id: item.id, classes: classes_by_skill.get(WEAPON_SKILLS.get(item.subclassID)) ?? 0, is_two_handed: TWO_HANDED_TYPES.has(item.inventoryType) });
		}
	}

	return usable_items = { weapons, shields };
};

/**
 * Get random weapons, and a shield if it is common for those who can use them.
 * @param {Shuffle} shuffle
 * @param {number} classes - Bits of the classes that have to be able to use them, any of them is enough
 * @returns {Promise<Map<number, { item_id: number }>>} by slot
 */
const get_random_weapons = async (shuffle, classes) => {
	const { weapons, shields } = await get_usable_items();
	const items = new Map();

	const weapon = shuffle('weapon', weapons.filter(item => (item.classes & classes) !== 0))[0];
	if (weapon === undefined)
		return items;

	items.set(SLOT_MAIN_HAND, { item_id: weapon.id });
	if (weapon.is_two_handed)
		return items;

	const users = weapon.classes & classes;
	const shield = shuffle('shield', shields.filter(item => (item.classes & users) !== 0))[0];

	if (shield !== undefined)
		items.set(SLOT_OFF_HAND, { item_id: shield.id });
	else if ((users & TWIN_WEAPON_CLASSES) !== 0)
		items.set(SLOT_OFF_HAND, { item_id: weapon.id });

	return items;
};

module.exports = { is_visible, get_random_equipment, get_random_armor, get_random_weapons };
