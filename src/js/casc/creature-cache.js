/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// The game asks the server for the name and looks of each creature it meets, and keeps the answers.
const log = require('../log');
const { read_cache_file } = require('./client-cache');

const CACHE_MAGIC = 'BOMW';
const HEADER_SIZE = 24;
const ENTRY_HEADER_SIZE = 8;

// a creature can have up to four names, each with a second one that some languages use for females.
const NAME_COUNT = 8;

// 3 flags, type, family, classification and 2 pet spells.
const DETAILS_SIZE = 26;
const DISPLAY_SIZE = 12;

// health and mana, and what follows the number of quest items and currencies.
const MODIFIERS_SIZE = 8;
const REQUIREMENTS_SIZE = 32;

/**
 * Read an answer of the server.
 * @param {Buffer} data
 * @returns {{ name: string, display_ids: number[] }|null} null if it is not in the expected format
 */
const read_record = (data) => {
	let bit = 0;
	const read_bits = count => {
		let value = 0;
		for (; count > 0; count--, bit++)
			value = (value << 1) | ((data.readUInt8(bit >> 3) >> (7 - (bit & 7))) & 1);

		return value;
	};

	// the text of these comes after everything else.
	const texts_size = read_bits(11) + read_bits(11) + read_bits(6);

	// whether it is a leader.
	read_bits(1);

	const name_sizes = Array.from({ length: NAME_COUNT }, () => read_bits(11));
	const names_ofs = Math.ceil(bit / 8);
	const name_end = names_ofs + name_sizes[0] - 1;
	if (name_sizes[0] < 2 || data.indexOf(0, names_ofs) !== name_end)
		return null;

	let ofs = names_ofs + name_sizes.reduce((sum, size) => sum + size, 0) + DETAILS_SIZE;
	const display_count = data.readUInt32LE(ofs);

	// followed by how likely all of them are together, and each has its ID, scale and how likely it is.
	ofs += 8;
	const displays_end = ofs + (display_count * DISPLAY_SIZE);
	if (displays_end > data.length)
		return null;

	const display_ids = [];
	for (; ofs < displays_end; ofs += DISPLAY_SIZE)
		display_ids.push(data.readUInt32LE(ofs));

	ofs += MODIFIERS_SIZE;
	const quest_count = data.readUInt32LE(ofs) + data.readUInt32LE(ofs + 4);

	// what is after the looks is only used to check that everything before it was read correctly.
	ofs += 8 + REQUIREMENTS_SIZE + texts_size + (quest_count * 4);
	if (ofs !== data.length)
		return null;

	return { name: data.toString('utf8', names_ofs, name_end), display_ids };
};

const parse_cache = (data) => {
	if (data.length < HEADER_SIZE || data.toString('latin1', 0, 4) !== CACHE_MAGIC)
		throw new Error('not a creature cache');

	const creatures = new Map();
	let unknown_count = 0;

	let ofs = HEADER_SIZE;
	while (ofs + ENTRY_HEADER_SIZE <= data.length) {
		const id = data.readUInt32LE(ofs);
		const size = data.readUInt32LE(ofs + 4);

		const start = ofs + ENTRY_HEADER_SIZE;
		ofs = start + size;

		// the last entry is empty, and the game may still be writing to the file.
		if (size === 0 || ofs > data.length)
			break;

		let record = null;
		try {
			record = read_record(data.subarray(start, ofs));
		} catch {
			// it ends too early.
		}

		if (record !== null)
			creatures.set(id, record);
		else
			unknown_count++;
	}

	return { creatures, unknown_count };
};

/**
 * Get the creatures which the game received from the server. These are only available for local
 * installations.
 * @returns {Promise<Map<number, { name: string, display_ids: number[] }>>} by creature ID.
 */
const get_creatures = async () => {
	try {
		const cache = await read_cache_file('WDB', 'creaturecache.wdb');
		if (!cache)
			return new Map();

		const { creatures, unknown_count } = parse_cache(cache.data);
		log.write('Loaded %d creatures from cache %s, %d are in an unknown format', creatures.size, cache.file, unknown_count);
		return creatures;
	} catch (e) {
		// this is optional, the game may never have been started.
		log.write('Unable to load creature cache: %s', e.message);
		return new Map();
	}
};

module.exports = { get_creatures };
