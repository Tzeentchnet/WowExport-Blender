/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const db2 = require('../casc/db2');
const log = require('../log');

// indexed by the lowest bits of basic liquid types, and by LiquidType.SoundBank
const LIQUID_CATEGORIES = ['water', 'ocean', 'magma', 'slime'];

// LiquidType IDs for each of the categories when used in a WMO
const WMO_LIQUID_TYPES = [13, 14, 19, 20];

const FIRST_NONBASIC_LIQUID_TYPE = 21;
const WMO_FLAG_LIQUID_TYPE_DBC = 0x4;
const GROUP_FLAG_OCEAN = 0x80000;
const NO_LIQUID_TYPE = 15;

/**
 * Check if a tile of WMO liquid is not rendered.
 * @param {number} tile
 * @returns {boolean}
 */
const is_hidden_tile = tile => (tile & 0xF) === 0xF;

/**
 * Get the LiquidType ID for the liquid of a WMO group.
 * @param {number} wmo_flags
 * @param {{ flags: number, liquidType: number, liquid: { tiles: number[] } }} group
 * @returns {number}
 */
const get_wmo_liquid_type = (wmo_flags, group) => {
	const type = group.liquidType;
	let basic;

	if (wmo_flags & WMO_FLAG_LIQUID_TYPE_DBC) {
		if (type >= FIRST_NONBASIC_LIQUID_TYPE)
			return type;

		basic = (type - 1) & 3;
	} else if (type === NO_LIQUID_TYPE) {
		// older files have the type in the tiles instead
		basic = (group.liquid.tiles.find(tile => !is_hidden_tile(tile)) ?? 0) & 3;
	} else if (type < FIRST_NONBASIC_LIQUID_TYPE - 1) {
		basic = type & 3;
	} else {
		return type + 1;
	}

	if (basic === 0 && (group.flags & GROUP_FLAG_OCEAN))
		basic = 1;

	return WMO_LIQUID_TYPES[basic];
};

/**
 * Get what kind of liquid a LiquidType is.
 * @param {number} liquid_type
 * @returns {Promise<string|undefined>} water, ocean, magma or slime
 */
const get_liquid_category = async (liquid_type) => {
	try {
		const row = await db2.LiquidType.getRow(liquid_type);
		return LIQUID_CATEGORIES[row?.SoundBank];
	} catch (e) {
		log.write('Unable to look up liquid type %d: %s', liquid_type, e.message);
		return undefined;
	}
};

module.exports = { LIQUID_CATEGORIES, is_hidden_tile, get_wmo_liquid_type, get_liquid_category };
