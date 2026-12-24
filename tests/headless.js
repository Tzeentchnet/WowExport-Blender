/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DATA_PATH = process.env.TEST_DATA_PATH ?? path.join(__dirname, 'user_data');

// what the source code expects NW.js and the bundler to provide.
process.execPath = path.join(ROOT, 'node');
fs.mkdirSync(DATA_PATH, { recursive: true });

globalThis.BUILD_RELEASE = true;
globalThis.nw = {
	__dirname: ROOT,
	App: { dataPath: DATA_PATH, argv: [], manifest: { version: '0.0.0-test', flavour: 'test', guid: 'test' } }
};

const require_source = file => require(path.join(ROOT, 'src', 'js', file));

/**
 * Set up the application without its window. This can only be done once for each process.
 * @param {string} export_directory
 * @returns {object} core
 */
const start = (export_directory) => {
	const core = require_source('core');
	const constants = require_source('constants');

	// only builds have a copy of the extension next to the executable.
	constants.BLENDER.WORKER_SCRIPT = path.join(ROOT, 'addons', 'blender', 'wow_export', 'worker.py');

	// there is no window to redraw, which progress otherwise waits for.
	require_source('generics').redraw = async () => {};

	const defaults = fs.readFileSync(constants.CONFIG.DEFAULT_PATH, 'utf8').replace(/^\/\/.*$/gm, '');

	core.view = core.makeNewView();
	core.view.config = { ...JSON.parse(defaults), exportDirectory: export_directory, allowCacheCollection: false };
	core.view.selectedCDNRegion = { tag: constants.PATCH.DEFAULT_REGION };

	// settings do not change here, so watchers are only called for the initial value.
	core.view.$watch = (key, callback, options) => {
		if (options?.immediate)
			callback(key.split('.').reduce((value, part) => value?.[part], core.view));

		return () => {};
	};

	return core;
};

/**
 * Start loading what the application does before a game can be opened.
 */
const preload = async () => {
	require_source('casc/listfile').preload();
	require_source('casc/dbd-manifest').preload();
	await require_source('casc/tact-keys').load();
};

module.exports = { ROOT, require_source, start, preload };
