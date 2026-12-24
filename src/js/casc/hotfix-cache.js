/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

const path = require('path');
const fsp = require('fs').promises;
const log = require('../log');
const core = require('../core');
const FieldType = require('../db/FieldType');
const { flags: LOCALE_FLAGS } = require('./locale-flags');

const CACHE_FILE = 'DBCache.bin';
const CACHE_MAGIC = 'XFTH';
const CACHE_VERSION = 9;

const HEADER_SIZE = 44;
const ENTRY_HEADER_SIZE = 32;

const STATUS_VALID = 1;

const FIELD_SIZES = new Map([
	[FieldType.Int8, 1],
	[FieldType.UInt8, 1],
	[FieldType.Int16, 2],
	[FieldType.UInt16, 2],
	[FieldType.Int32, 4],
	[FieldType.UInt32, 4],
	[FieldType.Int64, 8],
	[FieldType.UInt64, 8],
	[FieldType.Float, 4],
	[FieldType.Relation, 4]
]);

/**
 * Find the directory of a product (eg `_retail_`) within an installation.
 * @param {string} install_dir
 * @param {string} product
 * @returns {Promise<string|null>}
 */
const find_product_dir = async (install_dir, product) => {
	for (const entry of await fsp.readdir(install_dir, { withFileTypes: true })) {
		if (!entry.isDirectory() || !entry.name.startsWith('_'))
			continue;

		const product_dir = path.join(install_dir, entry.name);
		try {
			const info = await fsp.readFile(path.join(product_dir, '.flavor.info'), 'utf8');
			if (info.trim().split(/\r?\n/).pop().trim() === product)
				return product_dir;
		} catch {
			// not the directory of a product.
		}
	}

	return null;
};

/**
 * Find the hotfix cache for the selected locale. If the game is only used in
 * another language, the most recent cache is used instead.
 * @param {string} product_dir
 * @param {number} locale
 * @returns {Promise<string|null>}
 */
const find_cache_file = async (product_dir, locale) => {
	const cache_dir = path.join(product_dir, 'Cache', 'ADB');
	const locale_name = Object.keys(LOCALE_FLAGS).find(name => LOCALE_FLAGS[name] === locale);

	let latest = null;
	let latest_time = -1;

	for (const name of await fsp.readdir(cache_dir)) {
		const file = path.join(cache_dir, name, CACHE_FILE);
		try {
			const stat = await fsp.stat(file);
			if (name === locale_name)
				return file;

			if (stat.mtimeMs > latest_time) {
				latest = file;
				latest_time = stat.mtimeMs;
			}
		} catch {
			// no cache for this locale.
		}
	}

	return latest;
};

/**
 * Get the records of a table from the contents of a hotfix cache.
 * @param {Buffer} data
 * @param {number} table_hash
 * @returns {Map<number, Buffer>} record data by record ID.
 */
const parse_cache = (data, table_hash) => {
	if (data.length < HEADER_SIZE || data.toString('latin1', 0, 4) !== CACHE_MAGIC)
		throw new Error('not a hotfix cache');

	const version = data.readUInt32LE(4);
	if (version !== CACHE_VERSION)
		throw new Error('unsupported version ' + version);

	// the same record can be changed by multiple hotfixes, the most recent one applies.
	const latest = new Map();

	let ofs = HEADER_SIZE;
	while (ofs + ENTRY_HEADER_SIZE <= data.length) {
		if (data.toString('latin1', ofs, ofs + 4) !== CACHE_MAGIC)
			throw new Error('unexpected data at offset ' + ofs);

		const push_id = data.readInt32LE(ofs + 8);
		const entry_hash = data.readUInt32LE(ofs + 16);
		const record_id = data.readUInt32LE(ofs + 20);
		const size = data.readUInt32LE(ofs + 24);
		const status = data.readUInt8(ofs + 28);

		const start = ofs + ENTRY_HEADER_SIZE;
		ofs = start + size;

		// the game may still be writing to the file.
		if (ofs > data.length)
			break;

		if (entry_hash === table_hash && push_id >= (latest.get(record_id)?.push_id ?? -Infinity))
			latest.set(record_id, { push_id, status, data: data.subarray(start, ofs) });
	}

	const records = new Map();
	for (const [record_id, entry] of latest) {
		if (entry.status === STATUS_VALID && entry.data.length > 0)
			records.set(record_id, entry.data);
	}

	return records;
};

/**
 * Get the records of a table which the game received as hotfixes. These are
 * only available for local installations.
 * @param {number} table_hash
 * @returns {Promise<Map<number, Buffer>>} record data by record ID.
 */
const get_records = async (table_hash) => {
	const casc = core.view.casc;
	if (casc.isRemote)
		return new Map();

	try {
		const product_dir = await find_product_dir(casc.dir, casc.build.Product);
		const file = product_dir && await find_cache_file(product_dir, casc.locale);
		if (!file)
			return new Map();

		const records = parse_cache(await fsp.readFile(file), table_hash);
		log.write('Loaded %d records of table %s from hotfix cache %s', records.size, table_hash.toString(16), file);
		return records;
	} catch (e) {
		// hotfixes are optional, the game may never have been started.
		log.write('Unable to load hotfix cache: %s', e.message);
		return new Map();
	}
};

/**
 * Read text and number fields from the data of a hotfix record.
 * @param {Buffer} data
 * @param {Map<string, symbol|Array>} schema schema of the table.
 * @param {string[]} fields names of the fields to read.
 * @returns {object|null} null if the record does not match the schema, such as hotfixes for another version.
 */
const read_fields = (data, schema, fields) => {
	const out = {};
	let ofs = 0;

	for (const [name, type] of schema) {
		const [field_type, count] = Array.isArray(type) ? type : [type, 1];
		if (field_type === FieldType.NonInlineID)
			continue;

		const is_wanted = fields.includes(name);

		if (field_type === FieldType.String) {
			for (let i = 0; i < count; i++) {
				const end = data.indexOf(0, ofs);
				if (end === -1)
					return null;

				if (is_wanted && i === 0)
					out[name] = data.toString('utf8', ofs, end);

				ofs = end + 1;
			}

			continue;
		}

		const size = FIELD_SIZES.get(field_type);
		if (ofs + (size * count) > data.length)
			return null;

		if (is_wanted) {
			if (size > 4 || field_type === FieldType.Float)
				throw new Error('Unsupported type for hotfix field ' + name);

			const is_unsigned = field_type === FieldType.UInt8 || field_type === FieldType.UInt16 || field_type === FieldType.UInt32;
			out[name] = is_unsigned ? data.readUIntLE(ofs, size) : data.readIntLE(ofs, size);
		}

		ofs += size * count;
	}

	return ofs === data.length ? out : null;
};

module.exports = { get_records, read_fields };
