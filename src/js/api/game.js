/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const path = require('path');
const core = require('../core');
const log = require('../log');
const constants = require('../constants');
const InstallType = require('../install-type');
const CASCLocal = require('../casc/casc-source-local');
const ApiError = require('./api-error');
const { get_other_folders } = require('./export-folders');

const PATH_PARAM = { type: 'string', minLength: 1, description: 'Folder of the installation, such as C:\\World of Warcraft. The one which was opened last if left out.' };

let source = null;

/**
 * Get the game which is open.
 * @returns {CASC}
 */
const get_game = () => {
	if (core.view.casc)
		return core.view.casc;

	if (core.view.mpq)
		throw new ApiError('NO_GAME', 'A legacy installation is open, which is not supported here. Restart the application to open another one.');

	throw new ApiError('NO_GAME', 'No game is open, use open_game first.');
};

const describe_build = (build) => {
	const product = constants.PRODUCTS.find(entry => entry.product === build.Product);
	return { product: build.Product, title: product?.title, version: build.Version ?? build.VersionsName };
};

const describe_game = () => {
	const casc = core.view.casc;
	return casc ? { path: casc.dir, ...describe_build(casc.build) } : null;
};

/**
 * Read which versions of the game are in an installation.
 * @param {string} [install_path]
 * @returns {Promise<CASCLocal>}
 */
const read_installation = async (install_path) => {
	install_path ??= core.view.config.recentLocal[0]?.path;
	if (install_path === undefined)
		throw new ApiError('INVALID', 'path is required, as no installation has been opened before.');

	// each source listens for changes to the settings, so use the same one again.
	if (source?.dir !== install_path)
		source = new CASCLocal(install_path);

	try {
		await source.init();
	} catch (e) {
		log.write('Failed to read installation %s: %s', install_path, e.message);
		throw new ApiError('NOT_FOUND', 'There is no World of Warcraft installation in ' + install_path + '. Use the folder which contains .build.info.');
	}

	return source;
};

const is_open = (install, build) => {
	const casc = core.view.casc;
	return casc.dir !== undefined && path.relative(casc.dir, install.dir) === '' && casc.build.Product === build.Product;
};

const get_status = {
	title: 'Get status',
	description: 'Get the state of the application: which game is open, where files are exported to, and whether it is busy.',
	params: { type: 'object', properties: {} },

	// this also has to work while something else is running.
	is_immediate: true,

	run: async () => ({
		version: constants.VERSION,
		game: describe_game(),
		is_busy: core.view.isBusy > 0,
		export_directory: core.view.config.exportDirectory,
		other_export_folders: get_other_folders(),
		recent_installations: core.view.config.recentLocal.map(entry => ({ path: entry.path, product: entry.product }))
	})
};

const list_builds = {
	title: 'List versions of the game',
	description: 'List the versions of World of Warcraft in an installation on this computer.',
	params: { type: 'object', properties: { path: PATH_PARAM } },

	run: async (params) => {
		const install = await read_installation(params.path);
		return { path: install.dir, builds: install.builds.map(describe_build) };
	}
};

const open_game = {
	title: 'Open the game',
	changes: 'application',
	description: 'Open an installation of World of Warcraft on this computer. Everything else needs this first. It takes several seconds, and another version can only be opened after restarting the application.',
	params: {
		type: 'object',
		properties: {
			path: PATH_PARAM,
			product: { type: 'string', minLength: 1, description: 'Version to open, such as wow for retail. See list_builds. Only required if there are several.' }
		}
	},

	run: async (params, context) => {
		const install = await read_installation(params.path);
		const products = install.builds.map(build => build.Product);

		let product = params.product;
		if (product === undefined)
			product = params.path === undefined ? core.view.config.recentLocal[0].product : products.length === 1 ? products[0] : undefined;

		if (product === undefined)
			throw new ApiError('AMBIGUOUS', 'There are several versions, choose one of them with product.', { products });

		const index = products.indexOf(product);
		if (index === -1)
			throw new ApiError('NOT_FOUND', 'The product ' + product + ' is not part of this installation.', { products });

		if (core.view.casc || core.view.mpq) {
			if (core.view.casc && is_open(install, install.builds[index]))
				return describe_game();

			throw new ApiError('ALREADY_OPEN', 'Another version is open. Restart the application to change it.', { game: describe_game() });
		}

		context.on_progress({ message: 'Opening ' + describe_build(install.builds[index]).title });

		try {
			await install.load(index);
		} catch (e) {
			// neither of these is reset if loading stops halfway.
			core.view.casc = null;
			if (core.view.isLoading)
				core.hideLoadingScreen();

			throw e;
		}

		core.view.installType = InstallType.CASC;
		core.events.emit('game-opened');
		return describe_game();
	}
};

module.exports = { get_game, operations: { get_status, list_builds, open_game } };
