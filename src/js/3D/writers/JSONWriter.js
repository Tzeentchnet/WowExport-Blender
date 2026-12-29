/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>
	License: MIT

	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */
const generics = require('../../generics');
const path = require('path');
const FileWriter = require('../../file-writer');
const staging = require('../../staging');

// Data is written in parts down to this depth, as a single string is not long enough for the largest buildings.
const PART_DEPTH = 3;

const convert_value = (key, value) => {
	// Handle serialization of BigInt, as JS will not handle it as per spec (TC39)
	if (typeof value === 'bigint')
		return value.toString();

	return ArrayBuffer.isView(value) ? Array.from(value) : value;
};

/**
 * Get the same text as JSON.stringify() with tabs, in several parts.
 * @param {any} value
 * @param {number} [depth]
 * @returns {Generator<string>} Nothing for values which JSON does not have.
 */
function* get_parts(value, depth = 0) {
	const is_list = Array.isArray(value);
	const is_split = is_list || (typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype);

	if (depth === PART_DEPTH || !is_split) {
		const text = JSON.stringify(value, convert_value, '\t');
		if (text !== undefined)
			yield text.replaceAll('\n', '\n' + '\t'.repeat(depth));

		return;
	}

	const line = '\n' + '\t'.repeat(depth + 1);
	let is_empty = true;

	for (const key of is_list ? value.keys() : Object.keys(value)) {
		const parts = get_parts(value[key], depth + 1);
		const first = parts.next();
		if (first.done && !is_list)
			continue;

		yield (is_empty ? (is_list ? '[' : '{') : ',') + line + (is_list ? '' : JSON.stringify(key) + ': ');
		yield first.done ? 'null' : first.value;
		yield* parts;
		is_empty = false;
	}

	if (is_empty)
		yield is_list ? '[]' : '{}';
	else
		yield line.slice(0, -1) + (is_list ? ']' : '}');
}

class JSONWriter {
	/**
	 * Construct a new JSONWriter instance.
	 * @param {string} out 
	 */
	constructor(out) {
		this.out = out;
		this.data = {};
	}

	/**
	 * Add a property to this JSON.
	 * @param {string} name 
	 * @param {object} data 
	 */
	addProperty(name, data) {
		this.data[name] = data;
	}

	/**
	 * Write the JSON to disk.
	 * @param {boolean} overwrite
	 */
	async write(overwrite = true) {
		// If overwriting is disabled, check file existence.
		if (!overwrite && await generics.fileExists(this.out))
			return;

		await generics.createDirectory(path.dirname(this.out));
		const writer = new FileWriter(this.out);

		if (staging.contains(this.out)) {
			await writer.write(JSON.stringify(this.data, convert_value));
		} else {
			for (const part of get_parts(this.data))
				await writer.write(part);
		}

		await writer.writeLine('');
		await writer.close();
	}
}

module.exports = JSONWriter;
