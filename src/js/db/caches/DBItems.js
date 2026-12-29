/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>
	License: MIT

	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */
const log = require('../../log');
const db2 = require('../../casc/db2');
const hotfix_cache = require('../../casc/hotfix-cache');
const { get_slot_id_for_inventory_type, SHOULDER_SLOT_L, SHOULDER_SLOT_R } = require('../../wow/EquipmentSlots');

const ITEM_SPARSE_HASH = 0x919BE54E;
const HOTFIX_FIELDS = ['Display_lang', 'OverallQualityID'];

const items_by_id = new Map();
let is_initialized = false;
let init_promise = null;

const initialize_items = async () => {
	if (is_initialized)
		return;

	if (init_promise)
		return init_promise;

	init_promise = (async () => {
		log.write('Loading item cache...');

		const item_rows = await db2.Item.getAllRows();
		const item_sparse_rows = await db2.ItemSparse.getAllRows();

		const add_item = (item_id, name, quality, inventory_type, item_row) => {
			items_by_id.set(item_id, {
				id: item_id,
				name: name ?? 'Unknown item #' + item_id,
				isUnknown: name === undefined,
				inventoryType: inventory_type,
				quality: quality ?? 0,
				classID: item_row?.ClassID ?? 0,
				subclassID: item_row?.SubclassID ?? 0,
				iconFileDataID: item_row?.IconFileDataID ?? 0
			});
		};

		for (const [item_id, row] of item_sparse_rows)
			add_item(item_id, row.Display_lang, row.OverallQualityID, row.InventoryType, item_rows.get(item_id));

		// the game files do not include the names of all items, some are only sent by the server.
		const hotfixes = await hotfix_cache.get_records(ITEM_SPARSE_HASH);
		const schema = db2.ItemSparse.schema;
		let hotfix_count = 0;

		for (const [item_id, item_row] of item_rows) {
			if (item_sparse_rows.has(item_id))
				continue;

			const record = hotfixes.get(item_id);
			const hotfix = record && hotfix_cache.read_fields(record, schema, HOTFIX_FIELDS);
			if (hotfix)
				hotfix_count++;

			add_item(item_id, hotfix?.Display_lang || undefined, hotfix?.OverallQualityID, item_row.InventoryType, item_row);
		}

		log.write('Loaded names of %d items from hotfixes', hotfix_count);
		log.write('Loaded %d items into cache', items_by_id.size);
		is_initialized = true;
		init_promise = null;
	})();

	return init_promise;
};

const ensure_initialized = async () => {
	if (!is_initialized)
		await initialize_items();
};

const get_item_by_id = (item_id) => {
	return items_by_id.get(item_id) ?? null;
};

const get_all_items = () => {
	return items_by_id.values();
};

const get_item_slot_id = (item_id) => {
	const item = items_by_id.get(item_id);
	if (!item)
		return null;

	return get_slot_id_for_inventory_type(item.inventoryType);
};

// item class 2 = Weapon, subclass 2 = Bow
const ITEM_CLASS_WEAPON = 2;
const ITEM_SUBCLASS_BOW = 2;

const INVENTORY_TYPE_SHIELD = 14;

const SLOT_MAIN_HAND = 16;
const SLOT_OFF_HAND = 17;

/**
 * Get the slots that an item can be worn in, starting with the usual one.
 * @param {number} item_id
 * @returns {number[]}
 */
const get_item_slots = (item_id) => {
	const slot_id = get_item_slot_id(item_id);
	if (slot_id === null)
		return [];

	if (slot_id === SHOULDER_SLOT_L)
		return [SHOULDER_SLOT_L, SHOULDER_SLOT_R];

	if (items_by_id.get(item_id).classID === ITEM_CLASS_WEAPON)
		return slot_id === SLOT_OFF_HAND ? [SLOT_OFF_HAND, SLOT_MAIN_HAND] : [SLOT_MAIN_HAND, SLOT_OFF_HAND];

	return [slot_id];
};

const is_cache_initialized = () => {
	return is_initialized;
};

const is_item_bow = (item_id) => {
	const item = items_by_id.get(item_id);
	if (!item)
		return false;

	return item.classID === ITEM_CLASS_WEAPON && item.subclassID === ITEM_SUBCLASS_BOW;
};

const is_item_shield = item_id => items_by_id.get(item_id)?.inventoryType === INVENTORY_TYPE_SHIELD;

module.exports = {
	initialize: initialize_items,
	ensureInitialized: ensure_initialized,
	getItemById: get_item_by_id,
	getAllItems: get_all_items,
	getItemSlotId: get_item_slot_id,
	getItemSlots: get_item_slots,
	isInitialized: is_cache_initialized,
	isItemBow: is_item_bow,
	isItemShield: is_item_shield
};
