/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// This decides where files can be created from here, which is only up to the user.
const fs = require('fs');
const path = require('path');
const core = require('../core');
const ApiError = require('./api-error');

// names which are not valid on all systems, or which Windows changes into others.
const INVALID_NAME_PATTERN = /[<>:"|?*\\]|[. ]$/;

/**
 * Get the folders which the user has added for exports from here, in addition to the export directory.
 * @returns {string[]}
 */
const get_other_folders = () => core.view.config.assistantExportFolders.filter(folder => path.isAbsolute(folder)).map(folder => path.resolve(folder));

const is_inside = (folder, directory) => {
	const relative = path.relative(folder, directory);
	return !path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..';
};

/**
 * Get where a directory is on the disk, as any part of its path can be a link to another one.
 * @param {string} directory - Does not have to exist
 * @returns {string}
 */
const get_real_path = (directory) => {
	// links to something that does not exist are an error.
	if (fs.lstatSync(directory, { throwIfNoEntry: false }) !== undefined)
		return fs.realpathSync(directory);

	const parent = path.dirname(directory);
	return parent === directory ? directory : path.join(get_real_path(parent), path.basename(directory));
};

/**
 * Get the directory to export to, which nothing is written outside of.
 * @param {string} [folder] - Inside of the export directory, or a full path inside of any folder that the user allows
 * @returns {string}
 */
const get_directory = (folder) => {
	const root = path.resolve(core.view.config.exportDirectory);
	if (folder === undefined)
		return root;

	const directory = path.resolve(root, folder);
	const allowed = [root, ...get_other_folders()];

	// nothing else is looked up on the disk, as this alone would connect to other computers for some paths.
	const parent = allowed.find(allowed_folder => is_inside(allowed_folder, directory));
	const reject = (message) => {
		throw new ApiError('INVALID', message + ' The user can add folders under Export Folders for AI Assistants in the settings of the application.', { export_directory: root, other_export_folders: allowed.slice(1) });
	};

	if (parent === undefined)
		reject('folder has to be inside of the export directory, such as my_project/creatures, or inside of another folder that the user has allowed.');

	// C:folder is neither a full path nor one inside of the export directory.
	const has_only_drive = path.parse(folder).root !== '' && !path.isAbsolute(folder);
	if (has_only_drive || path.relative(parent, directory).split(path.sep).some(name => INVALID_NAME_PATTERN.test(name)))
		throw new ApiError('INVALID', 'folder has a name which is not valid.');

	const real_directory = get_real_path(directory);
	if (!allowed.some(allowed_folder => is_inside(get_real_path(allowed_folder), real_directory)))
		reject('folder is a link to ' + real_directory + ', which the user has not allowed.');

	return directory;
};

/**
 * Get a folder inside of the one to export to, for a single file.
 * @param {string} [folder] - See get_directory()
 * @param {string} subfolder
 * @returns {string} relative to the directory that everything is exported to
 */
const get_subfolder = (folder, subfolder) => {
	const directory = get_directory(folder);
	const inner_directory = path.join(directory, subfolder);
	if (!is_inside(directory, inner_directory))
		throw new ApiError('INVALID', 'The folder ' + subfolder + ' has to be inside of the one for everything, such as gryphon/wing_flap.');

	return path.relative(directory, get_directory(inner_directory));
};

/**
 * Whether something can be the name of a file, on all systems.
 * @param {string} name
 * @returns {boolean}
 */
const is_valid_name = name => name !== '' && !INVALID_NAME_PATTERN.test(name) && !name.includes('/');

module.exports = { get_other_folders, get_directory, get_subfolder, is_valid_name };
