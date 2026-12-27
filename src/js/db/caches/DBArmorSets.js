/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// Sets of armor as they are listed in the wardrobe of the game.
const log = require('../../log');
const db2 = require('../../casc/db2');
const DBItems = require('./DBItems');
const { get_allowed_classes, allows_race } = require('../../wow/player-masks');

// a set can have several items for a slot, which look the same.
const FLAG_PRIMARY = 0x1;

/**
 * @typedef {object} ArmorSet
 * @property {number} id
 * @property {string} name
 * @property {string|undefined} group - Where it is from, such as the name of a raid
 * @property {string|undefined} version - Such as Mythic, if there are several with the same name
 * @property {number} classes - Bits of the classes which can wear it
 * @property {Map<number, Array<{ item_id: number, modifier_id: number }>>} slots - Items which can be used for each slot
 */

/** @type {Map<number, ArmorSet>} */
const sets = new Map();
let init_promise = null;

const initialize = () => init_promise ??= (async () => {
	await DBItems.ensureInitialized();

	const groups = await db2.TransmogSetGroup.getAllRows();
	const descriptions = await db2.ItemNameDescription.getAllRows();

	for (const [id, row] of await db2.TransmogSet.getAllRows()) {
		if (!row.Name_lang)
			continue;

		sets.set(id, {
			id,
			name: row.Name_lang,
			group: groups.get(row.TransmogSetGroupID)?.Name_lang || undefined,
			version: descriptions.get(row.ItemNameDescriptionID)?.Description_lang || undefined,
			classes: get_allowed_classes(row.ClassMask),
			slots: new Map()
		});
	}

	const appearances = await db2.ItemModifiedAppearance.getAllRows();
	const rows = [...(await db2.TransmogSetItem.getAllRows()).values()].sort((a, b) => (b.Flags & FLAG_PRIMARY) - (a.Flags & FLAG_PRIMARY));

	for (const row of rows) {
		const slots = sets.get(row.TransmogSetID)?.slots;
		const appearance = appearances.get(row.ItemModifiedAppearanceID);
		const slot_id = appearance && DBItems.getItemSlotId(appearance.ItemID);
		if (!slots || !slot_id)
			continue;

		if (!slots.has(slot_id))
			slots.set(slot_id, []);

		slots.get(slot_id).push({ item_id: appearance.ItemID, modifier_id: appearance.ItemAppearanceModifierID });
	}

	for (const [id, set] of sets) {
		if (set.slots.size === 0)
			sets.delete(id);
	}

	log.write('Loaded %d sets of armor', sets.size);
})().catch(e => {
	// Classic versions of the game do not have them.
	log.write('Sets of armor are not available: %s', e.message);
	sets.clear();
});

/**
 * Get what a character of a race wears if it has a set.
 * @param {ArmorSet} set
 * @param {number} race_bit
 * @returns {Promise<Map<number, { item_id: number, modifier_id: number }>>} by slot, without those that its race can't wear
 */
const get_items = async (set, race_bit) => {
	const items = new Map();

	for (const [slot_id, options] of set.slots) {
		for (const option of options) {
			const row = await db2.ItemSparse.getRow(option.item_id);
			if (row !== null && !allows_race(row.AllowableRace ?? -1, race_bit))
				continue;

			items.set(slot_id, option);
			break;
		}
	}

	return items;
};

module.exports = {
	ensureInitialized: initialize,
	get_all_sets: () => sets,
	get_items
};
