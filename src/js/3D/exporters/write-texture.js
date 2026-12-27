/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const core = require('../../core');
const recorder = require('../../export-recorder');
const staging = require('../../staging');
const BLPFile = require('../../casc/blp');

/**
 * What each export has written. Another one writes everything again, as the files may be gone by then.
 * @type {WeakMap<object, Set<string>>}
 */
const written = new WeakMap();

/**
 * Write a texture, unless the same export has already done so. The models of a map share many of
 * their textures, and converting them takes most of the time.
 * @param {ExportHelper} helper - Of the export
 * @param {number} file_data_id
 * @param {string} file
 * @param {object} [options]
 * @param {boolean} [options.raw=false] - Write the file of the game instead of converting it
 * @param {number} [options.mask=0b1111] - Channels to include
 * @returns {Promise<boolean>} false if it has already been written
 */
const write_texture = async (helper, file_data_id, file, { raw = false, mask = 0b1111 } = {}) => {
	if (!written.has(helper))
		written.set(helper, new Set());

	// each folder has its own copies if textures are not shared.
	const textures = written.get(helper);
	const key = [file_data_id, raw ? 'raw' : mask, file].join('>');
	const is_staged = staging.contains(file);

	// Blender does not keep staged files for the whole export, see BlendExporter.
	if (textures.has(key) && (!is_staged || staging.has(file))) {
		// still belongs to what is being exported.
		if (!is_staged)
			recorder.add_file(file);

		return false;
	}

	const data = await core.view.casc.getFile(file_data_id);
	await (raw ? data : new BLPFile(data).toModelTexture(mask)).writeToFile(file);

	textures.add(key);
	return true;
};

module.exports = { write_texture };
