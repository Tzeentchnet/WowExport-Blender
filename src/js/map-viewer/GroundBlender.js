/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

const path = require('path');
const { Worker } = require('worker_threads');
const constants = require('../constants');
const log = require('../log');

const WORKER_SCRIPT = path.join(constants.INSTALL_PATH, 'src', 'js', 'workers', 'ground-blender.js');

/**
 * Blends the ground textures of map tiles in another thread, so that moving through a map
 * stays smooth while tiles load. The thread starts with the first tile.
 */
class GroundBlender {
	/**
	 * @param {BufferWrapper} textures the .tex file of the map
	 * @param {number} wdt_flags
	 */
	constructor(textures, wdt_flags) {
		this._textures = textures;
		this._wdt_flags = wdt_flags;
		this._worker = null;
		this._requests = new Map();
		this._next_id = 0;
		this._stopped = false;
	}

	/**
	 * blend the ground textures of a tile into a single image.
	 * @param {BufferWrapper} tex_file its _tex0.adt file
	 * @returns {Promise<Uint8Array|null>} RGBA, or null if the tile has no textures or this has failed
	 */
	blend(tex_file) {
		if (this._stopped)
			return Promise.resolve(null);

		if (!this._worker)
			this._start();

		const data = get_contents(tex_file);
		return new Promise(resolve => {
			const id = this._next_id++;
			this._requests.set(id, resolve);
			this._worker.postMessage({ id, data });
		});
	}

	_start() {
		this._worker = new Worker(WORKER_SCRIPT, {
			workerData: { textures: get_contents(this._textures), wdt_flags: this._wdt_flags }
		});

		// the thread has its own copy
		this._textures = null;

		this._worker.on('message', ({ id, atlas, error }) => {
			if (error)
				log.write('Failed to blend ground textures: ' + error);

			this._requests.get(id)?.(atlas ?? null);
			this._requests.delete(id);
		});

		this._worker.on('error', e => {
			log.write('Failed to blend ground textures in the background: ' + e.message);
			this.dispose();
		});
	}

	/**
	 * stop the thread. tiles which are still waiting for it stay without an image.
	 */
	dispose() {
		this._stopped = true;
		this._textures = null;

		this._worker?.terminate();
		this._worker = null;

		for (const resolve of this._requests.values())
			resolve(null);

		this._requests.clear();
	}
}

/**
 * get everything in a file. those of the game are only unpacked while they are read.
 */
function get_contents(file) {
	file.processAllBlocks?.();
	return file.raw;
}

module.exports = GroundBlender;
