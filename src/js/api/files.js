/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const path = require('path');
const listfile = require('../casc/listfile');
const ApiError = require('./api-error');
const { search, suggest, get_page } = require('./search');
const { get_game } = require('./game');

const get_base_name = file => path.basename(file, path.extname(file));

/**
 * Get what the caller refers to, which does not have to exist.
 * @param {string|number} reference - File name or file data ID
 * @returns {{ file_data_id: number|undefined, name: string|undefined }} name is undefined for IDs
 */
const parse_reference = (reference) => {
	const text = String(reference).trim();

	// files without a known name are called unknown/123.blp, which can't be looked up.
	const id = /^(?:unknown[\\/])?(-?\d+)(?:\.[a-z]\w*)?$/i.exec(text)?.[1];
	if (id !== undefined)
		return { file_data_id: Number(id), name: undefined };

	const { file_path, file_data_id } = listfile.parseFileEntry(text);
	return { file_data_id: file_data_id ?? listfile.getByFilename(file_path), name: file_path };
};

/**
 * Find a file of the game.
 * @param {string|number} reference - File name or file data ID
 * @param {string[]} [candidates] - Entries of the listfile to suggest similar names from
 * @returns {{ file_data_id: number, name: string|undefined }} name is undefined if it is not known
 */
const find_file = (reference, candidates = []) => {
	const casc = get_game();
	const { file_data_id, name } = parse_reference(reference);

	if (file_data_id === undefined || !casc.fileExists(file_data_id)) {
		const suggestions = name === undefined ? [] : suggest(candidates.map(listfile.stripFileEntry), get_base_name(name), get_base_name);
		throw new ApiError('NOT_FOUND', 'There is no file ' + reference + ' in this version of the game.', suggestions.length > 0 ? { suggestions } : {});
	}

	return { file_data_id, name: listfile.getByID(file_data_id) };
};

/**
 * Search in the names of files.
 * @param {Array<{ file_path: string, file_data_id: number }>} files
 * @param {{ query: string, limit: number, offset?: number }} params
 * @param {GetRank} [get_rank]
 * @returns {{ total: number, items: Array<{ file: string, file_data_id: number }> }}
 */
const search_files = (files, params, get_rank) => {
	const matches = search(files, params.query, entry => entry.file_path, entry => get_base_name(entry.file_path), get_rank);
	return get_page(matches, params, ({ file_path, file_data_id }) => ({ file: file_path, file_data_id }));
};

const identify_files = {
	title: 'Identify files',
	description: 'Get the names of files from their file data IDs, which data tables have in columns that refer to a file. This also works the other way around. Some files have no known name, but can still be used with their ID.',
	params: {
		type: 'object',
		properties: {
			files: {
				type: 'array',
				minItems: 1,
				maxItems: 1000,
				items: { type: ['string', 'integer'], minLength: 1 },
				description: 'File data IDs, or file names such as interface/icons/inv_sword_39.blp.'
			}
		},
		required: ['files']
	},

	run: async (params) => {
		const casc = get_game();

		return {
			files: params.files.map(reference => {
				const { file_data_id, name } = parse_reference(reference);
				const exists = file_data_id !== undefined && casc.fileExists(file_data_id);
				return { file: (exists ? listfile.getByID(file_data_id) : undefined) ?? name, file_data_id, exists };
			})
		};
	}
};

module.exports = { get_base_name, parse_reference, find_file, search_files, operations: { identify_files } };
