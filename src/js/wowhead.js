/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>
	License: MIT

	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */

const charset = '0zMcmVokRsaqbdrfwihuGINALpTjnyxtgevElBCDFHJKOPQSUWXYZ123456';

// wowhead paperdoll slot index -> our slot id
// wowhead order: head, shoulder, back, chest, shirt, tabard, wrist, hands, waist, legs, feet, main, off
const WOWHEAD_SLOT_TO_SLOT_ID = {
	1: 1,   // head
	2: 3,   // shoulders
	3: 15,  // back
	4: 5,   // chest
	5: 4,   // shirt
	6: 19,  // tabard
	7: 9,   // wrists
	8: 10,  // hands
	9: 6,   // waist
	10: 7,  // legs
	11: 8,  // feet
	12: 16, // main-hand
	13: 17  // off-hand
};

// since version 15, everything has a fixed position: pairs of an option and its choice come first,
// then an item and its bonuses for each slot. Weapons also have an enchantment.
const CUSTOMIZATION_START = 6;
const CUSTOMIZATION_COUNT = 50;
const EQUIPMENT_START = CUSTOMIZATION_START + CUSTOMIZATION_COUNT * 2;
const WOWHEAD_MAIN_HAND = 12;

function decode(str) {
	if (!str)
		return 0;

	if (str.length === 1)
		return charset.indexOf(str);

	const chars = str.split('').reverse();
	let result = 0;

	for (let i = 0; i < chars.length; i++) {
		let value = charset.indexOf(chars[i]);
		if (value === -1)
			return 0;

		for (let j = 0; j < i; j++)
			value *= 58;

		result += value;
	}

	return result;
}

function decompress_zeros(str) {
	return str.replace(/9(.)/g, (_, count_char) => {
		const count = charset.indexOf(count_char);
		return count < 0 ? _ : '08'.repeat(count);
	});
}

// 7 is followed by how many more segments are empty, where 8 is what separates them
function decompress_empty(str) {
	return str.replace(/7(.)/g, (_, count_char) => {
		const count = charset.indexOf(count_char);
		return count < 0 ? _ : '8'.repeat(count);
	});
}

function extract_hash_from_url(url) {
	const match = url.match(/dressing-room#(.+)/);
	return match ? match[1] : null;
}

function wowhead_parse_hash(hash) {
	const version = charset.indexOf(hash[0]);
	const decompressed = decompress_zeros(hash.substring(1));

	if (version >= 15)
		return parse_v15(decompress_empty(decompressed).split('8'), version);

	return parse_legacy(decompressed.split('8'), version);
}

function parse_v15(segments, version) {
	const race = decode(segments[0]);

	// segment 1 is: gender (char 0) + class (char 1) + spec (char 2) + level (rest)
	const combined = segments[1] || '';
	const gender = charset.indexOf(combined[0] || '0');
	const clazz = charset.indexOf(combined[1] || '0');
	const spec = charset.indexOf(combined[2] || '0');
	const level = decode(combined.substring(3));

	// segment 2 is: npcOptions (char 0) + pepe (char 1) + mount (rest)
	const opts = segments[2] || '';
	const npc_options = charset.indexOf(opts[0] || '0');
	const pepe = charset.indexOf(opts[1] || '0');
	const mount = decode(opts.substring(2));

	const customizations = [];
	for (let i = CUSTOMIZATION_START; i < EQUIPMENT_START; i += 2) {
		const choice_id = decode(segments[i + 1]);
		if (choice_id !== 0)
			customizations.push(choice_id);
	}

	const equipment = {};
	for (const [wh_slot, slot_id] of Object.entries(WOWHEAD_SLOT_TO_SLOT_ID)) {
		const enchantments = Math.max(wh_slot - WOWHEAD_MAIN_HAND, 0);
		const item_id = decode(segments[EQUIPMENT_START + (wh_slot - 1) * 2 + enchantments]);
		if (item_id !== 0)
			equipment[slot_id] = item_id;
	}

	return {
		version,
		race,
		gender,
		class: clazz,
		spec,
		level,
		npc_options,
		pepe,
		mount,
		customizations,
		equipment
	};
}

function parse_legacy(segments, version) {
	// legacy format (v1-v14)
	const race = decode(segments[0]);
	const gender = charset.indexOf(segments[1]?.[0] || '0');
	const clazz = charset.indexOf(segments[1]?.[1] || '0');
	const spec = charset.indexOf(segments[1]?.[2] || '0');
	const level = decode(segments[1]?.substring(3) || '');
	const npc_options = charset.indexOf(segments[2]?.[0] || '0');
	const pepe = charset.indexOf(segments[2]?.[1] || '0');
	const mount = decode(segments[2]?.substring(2) || '');

	// customization data (segments 3-30)
	const customizations = [];
	for (let i = 3; i <= 30; i++) {
		const val = decode(segments[i] || '');
		if (val !== 0)
			customizations.push(val);
	}

	// equipment starts at segment 31 for legacy versions
	const equipment = {};
	const slot_map_legacy = {
		31: 1,   // head
		33: 3,   // shoulders
		35: 15,  // back
		37: 5,   // chest
		38: 10,  // hands
		40: 6,   // waist
		42: 7,   // legs
		44: 8    // feet
	};

	for (const [seg_idx, slot_id] of Object.entries(slot_map_legacy)) {
		const seg = segments[parseInt(seg_idx)] || '';
		const item_id = decode(seg.substring(Math.max(0, seg.length - 4)));
		if (item_id > 0)
			equipment[slot_id] = item_id;
	}

	return {
		version,
		race,
		gender,
		class: clazz,
		spec,
		level,
		npc_options,
		pepe,
		mount,
		customizations,
		equipment
	};
}

const wowhead_parse = (url) => {
	const hash = extract_hash_from_url(url);
	if (!hash)
		throw new Error('invalid wowhead url: missing dressing-room hash');

	return wowhead_parse_hash(hash);
};

module.exports = { wowhead_parse };
