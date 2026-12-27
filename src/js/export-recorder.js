/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const util = require('util');
const path = require('path');
const log = require('./log');

/**
 * What an export did, for callers which cannot look at the log or the export directory.
 * @typedef {object} ExportRecord
 * @property {Set<string>} files - Paths of everything that was written.
 * @property {string[]} warnings - Problems which did not stop the export.
 * @property {Object<string, number>} left_out - How much simple materials left out, by what it is.
 * @property {{ blended: Set<string>, cut_out: Set<string> }} see_through - Names of materials that are not solid, with simple materials.
 * @property {Map<string, object>} contents - Numbers about what is in files, such as their triangles.
 */

/** @type {ExportRecord|null} */
let active = null;

/**
 * Keep a record of what is exported until the callback is done.
 * @param {function(ExportRecord): Promise} callback
 * @returns {Promise}
 */
const record = async (callback) => {
	if (active !== null)
		throw new Error('Another export is already being recorded');

	active = { files: new Set(), warnings: [], left_out: {}, see_through: { blended: new Set(), cut_out: new Set() }, contents: new Map() };

	try {
		return await callback(active);
	} finally {
		active = null;
	}
};

/**
 * Add a file which has been written.
 * @param {string} file
 */
const add_file = (file) => {
	active?.files.add(path.normalize(file));
};

/**
 * Add numbers about what is in a file.
 * @param {string} file
 * @param {function(): object} get_contents - Only called if they are needed, as it can take a moment to count everything
 */
const add_contents = (file, get_contents) => {
	active?.contents.set(path.normalize(file), get_contents());
};

/**
 * Log a problem which leaves something out of the export, without stopping it.
 * @param {...any} parameters - Same as for log.write()
 */
const warn = (...parameters) => {
	log.write(...parameters);
	active?.warnings.push(util.format(...parameters));
};

/**
 * Log what simple materials left out, which is what the user or caller asked for.
 * @param {string} name - Of the file
 * @param {Object<string, number>} counts
 */
const leave_out = (name, counts) => {
	const entries = Object.entries(counts).filter(([, count]) => count > 0);
	if (entries.length === 0)
		return;

	log.write('Simple materials left out of %s: %s', name, entries.map(([key, count]) => count + ' ' + key.replaceAll('_', ' ')).join(', '));
	for (const [key, count] of active === null ? [] : entries)
		active.left_out[key] = (active.left_out[key] ?? 0) + count;
};

/**
 * Add the names of materials which are not solid, even with simple materials.
 * @param {{ blended?: string[], cut_out?: string[] }} names - Blended with what is behind them, or cut out of their texture
 */
const add_see_through = ({ blended = [], cut_out = [] }) => {
	for (const name of blended)
		active?.see_through.blended.add(name);

	for (const name of cut_out)
		active?.see_through.cut_out.add(name);
};

module.exports = { record, add_file, add_contents, warn, leave_out, add_see_through };
