/*!
	Part of wow.export (https://github.com/Kruithne/wow.export), License: MIT
	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */
const DBItems = require('../db/caches/DBItems');
const { get_slot_name, SHOULDER_SLOT_L } = require('./EquipmentSlots');

/**
 * Equip an item on the character of the Characters tab.
 * @param {object} core
 * @param {{ id: number, name: string }} item
 * @param {number|null} pending_slot - The slot that it was chosen for, which is used if the item fits
 * @returns {boolean} false if it is not something that characters can wear
 */
const equip_item = (core, item, pending_slot) => {
	const possible_slots = DBItems.getItemSlots(item.id);
	if (possible_slots.length === 0)
		return false;

	const [slot_id] = possible_slots;
	const slot_ids = [possible_slots.includes(pending_slot) ? pending_slot : slot_id];

	// shoulders are for both sides, unless there is something on the other one
	if (slot_id === SHOULDER_SLOT_L)
		slot_ids.push(...possible_slots.filter(sid => !slot_ids.includes(sid) && !core.view.chrEquippedItems[sid]));

	for (const sid of slot_ids) {
		core.view.chrEquippedItems[sid] = item.id;
		delete core.view.chrEquippedItemSkins[sid];
	}

	core.view.chrEquippedItems = { ...core.view.chrEquippedItems };
	core.view.chrEquippedItemSkins = { ...core.view.chrEquippedItemSkins };

	const equip_slot_name = get_slot_name(slot_ids.length === 1 ? slot_ids[0] : slot_id);
	core.setToast('success', `Equipped ${item.name} to ${equip_slot_name} slot.`, null, 2000);
	return true;
};

module.exports = { equip_item };
