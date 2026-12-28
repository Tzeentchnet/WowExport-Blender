/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const path = require('path');

/**
 * While a staging area is open, anything exported to its directory is handed to
 * the receiver instead of being written to disk.
 * @typedef {object} StagingArea
 * @property {string} directory
 * @property {function(string, Buffer): Promise} receive
 * @property {Set<string>} files - Everything the receiver already has.
 * @property {boolean} [reads_dds] - Whether the receiver can read textures which are DDS images.
 * @property {function(string, function(): Promise<BufferWrapper>): Promise<BufferWrapper>} [keep_texture] - Gets
 * a texture by its key, which is only converted if the receiver does not have it yet.
 */

/** @type {StagingArea|null} */
let area = null;

/**
 * @param {StagingArea|null} new_area
 */
const set_area = (new_area) => {
	area = new_area;
};

const reads_dds = () => area?.reads_dds === true;

/**
 * Get a texture which becomes part of a file, instead of being one itself.
 * @param {string} key - The same for the same result
 * @param {function(): Promise<BufferWrapper>} convert
 * @returns {Promise<BufferWrapper>}
 */
const get_texture = (key, convert) => area?.keep_texture ? area.keep_texture(key, convert) : convert();

/**
 * Check if a path is inside of the staging area.
 * @param {string} file
 * @returns {boolean}
 */
const contains = (file) => {
	if (area === null)
		return false;

	const relative = path.relative(area.directory, file);
	return !relative.startsWith('..') && !path.isAbsolute(relative);
};

/**
 * Check if a file has already been staged.
 * @param {string} file
 * @returns {boolean}
 */
const has = (file) => area !== null && area.files.has(path.normalize(file));

/**
 * @param {string} file
 * @param {Buffer} data
 */
const write = async (file, data) => {
	file = path.normalize(file);
	area.files.add(file);
	await area.receive(file, data);
};

module.exports = { set_area, reads_dds, get_texture, contains, has, write };
