/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// Which races and classes something is for, which data tables have as a bit for each of them.
const ALL_CLASSES = 0x1FFF;

const CLASS_DEATH_KNIGHT = 6;
const CLASS_DEMON_HUNTER = 12;

/**
 * Get the bit of a class.
 * @param {number} class_id
 * @returns {number}
 */
const get_class_mask = (class_id) => 1 << (class_id - 1);

/**
 * Get the classes that something is for, which are all of them if there is no restriction.
 * @param {number} mask
 * @returns {number}
 */
const get_allowed_classes = (mask) => mask === 0 ? ALL_CLASSES : mask & ALL_CLASSES;

/**
 * Check whether something is for a race.
 * @param {number|bigint|Array<number|bigint>} masks - Later versions of the game have several
 * @param {number} race_bit - Negative for races of NPCs, which do not have one
 * @returns {boolean}
 */
const allows_race = (masks, race_bit) => {
	const parts = [masks].flat().map(mask => Number(mask));
	if (parts.every(mask => mask === -1) || parts.every(mask => mask === 0))
		return true;

	return race_bit >= 0 && ((parts[race_bit >> 5] ?? 0) & (1 << (race_bit & 31))) !== 0;
};

module.exports = { ALL_CLASSES, CLASS_DEATH_KNIGHT, CLASS_DEMON_HUNTER, get_class_mask, get_allowed_classes, allows_race };
