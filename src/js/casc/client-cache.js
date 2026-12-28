/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// Files that the game saves what it received from the server in, which its own files do not have.
const path = require('path');
const fsp = require('fs').promises;
const core = require('../core');
const { flags: LOCALE_FLAGS } = require('./locale-flags');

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
 * Find the cache for the selected locale. If the game is only used in another
 * language, the most recent cache is used instead.
 * @param {string} cache_dir
 * @param {string} name
 * @param {number} locale
 * @returns {Promise<string|null>}
 */
const find_cache_file = async (cache_dir, name, locale) => {
	const locale_name = Object.keys(LOCALE_FLAGS).find(name => LOCALE_FLAGS[name] === locale);

	let latest = null;
	let latest_time = -1;

	for (const directory of await fsp.readdir(cache_dir)) {
		const file = path.join(cache_dir, directory, name);
		try {
			const stat = await fsp.stat(file);
			if (directory === locale_name)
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
 * Read a cache of the game that is open. These are only available for local installations, and
 * only if the game was started before.
 * @param {string} folder - Kind of cache, such as ADB
 * @param {string} name
 * @returns {Promise<{ file: string, data: Buffer }|null>}
 */
const read_cache_file = async (folder, name) => {
	const casc = core.view.casc;
	if (casc.isRemote)
		return null;

	const product_dir = await find_product_dir(casc.dir, casc.build.Product);
	const file = product_dir && await find_cache_file(path.join(product_dir, 'Cache', folder), name, casc.locale);
	return file ? { file, data: await fsp.readFile(file) } : null;
};

module.exports = { read_cache_file };
