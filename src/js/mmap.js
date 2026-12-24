/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>
	License: MIT

	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */
const fs = require('fs');
const path = require('path');
const log = require('./log');
const constants = require('./constants');

/**
 * Reads a file into memory in place of mapping it, for tests which run in Node.js.
 */
class FileObject {
	mapFile(file) {
		try {
			this.data = fs.readFileSync(file);
			this.isMapped = true;
		} catch (e) {
			this.lastError = e.message;
			this.isMapped = false;
		}

		return this.isMapped;
	}

	unmap() {
		this.data = undefined;
		this.isMapped = false;
	}
}

// the native module is linked against NW.js, any other program crashes when loading it.
const mmap_native = process.versions.nw ? require(path.join(constants.INSTALL_PATH, 'mmap.node')) : null;

const virtual_files = new Set();

/**
 * Create an object of the native module which only creates its data once.
 * @returns {object} mmap object
 */
const create_native_object = () => {
	const { prototype } = mmap_native.MmapObject;
	const { get: get_data } = Object.getOwnPropertyDescriptor(prototype, 'data');
	const mmap_obj = new mmap_native.MmapObject();

	// the native getter creates a new array of the entire file each time, all of which are counted as
	// used memory. reading a file in small pieces would then keep the garbage collector running.
	let data = null;
	Object.defineProperties(mmap_obj, {
		data: { get: () => data ??= get_data.call(mmap_obj) },
		unmap: {
			value: () => {
				data = null;
				return prototype.unmap.call(mmap_obj);
			}
		}
	});

	return mmap_obj;
};

/**
 * create memory-mapped file object and track it for cleanup.
 * @returns {object} mmap object
 */
const create_virtual_file = () => {
	const mmap_obj = mmap_native ? create_native_object() : new FileObject();
	virtual_files.add(mmap_obj);
	return mmap_obj;
};

/**
 * release all tracked memory-mapped files.
 * swallows errors to ensure all files are attempted.
 */
const release_virtual_files = () => {
	try {
		for (const mmap_obj of virtual_files) {
			try {
				if (mmap_obj.isMapped)
					mmap_obj.unmap();
			} catch (e) {
				// swallow individual unmap errors
			}
		}

		const count = virtual_files.size;
		virtual_files.clear();
		log.write('released %d memory-mapped files', count);
	} catch (e) {
		log.write('error during virtual file cleanup: %s', e.message);
	}
};

module.exports = {
	create_virtual_file,
	release_virtual_files
};
