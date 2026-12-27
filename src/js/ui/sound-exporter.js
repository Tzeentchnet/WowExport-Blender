/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const path = require('path');
const core = require('../core');
const { AUDIO_TYPE_OGG, AUDIO_TYPE_MP3, detectFileType } = require('./audio-helper');

const EXTENSIONS = { [AUDIO_TYPE_OGG]: '.ogg', [AUDIO_TYPE_MP3]: '.mp3' };

/**
 * Whether the name of a sound says which type of file it is, unlike those without a known name.
 * @param {string} file_name
 * @returns {boolean}
 */
const has_known_type = file_name => /\.(ogg|mp3)$/i.test(file_name);

/**
 * Get the name that a sound is exported with, without its folders and extension.
 * @param {string} file_name
 * @param {number|undefined} file_data_id
 * @returns {string}
 */
const get_export_base_name = (file_name, file_data_id) => core.config.exportNamedFiles || !file_data_id ? path.parse(file_name).name : String(file_data_id);

/**
 * Get the file name that a sound is exported with. Sounds are never converted.
 * @param {string} file_name
 * @param {number|undefined} file_data_id
 * @param {BufferWrapper} [data] - Its contents, only needed if the name does not have a known type
 * @returns {string}
 */
const get_export_name = (file_name, file_data_id, data) => {
	const { dir, ext } = path.parse(file_name);
	const extension = has_known_type(file_name) ? ext : EXTENSIONS[detectFileType(data)] ?? ext;
	return path.posix.join(dir, get_export_base_name(file_name, file_data_id) + extension);
};

module.exports = { has_known_type, get_export_base_name, get_export_name };
