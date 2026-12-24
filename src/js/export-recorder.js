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

	active = { files: new Set(), warnings: [] };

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
 * Log a problem which leaves something out of the export, without stopping it.
 * @param {...any} parameters - Same as for log.write()
 */
const warn = (...parameters) => {
	log.write(...parameters);
	active?.warnings.push(util.format(...parameters));
};

module.exports = { record, add_file, warn };
