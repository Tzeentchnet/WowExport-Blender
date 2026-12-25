/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const path = require('path');
const core = require('../core');
const constants = require('../constants');
const recorder = require('../export-recorder');
const listfile = require('../casc/listfile');
const ExportHelper = require('../casc/export-helper');
const model_utils = require('../ui/model-viewer-utils');
const AnimMapper = require('../3D/AnimMapper');
const GeosetMapper = require('../3D/GeosetMapper');
const { get_display_texture_index } = require('../3D/ReplaceableTextures');
const M2Loader = require('../3D/loaders/M2Loader');
const M3Loader = require('../3D/loaders/M3Loader');
const SKELLoader = require('../3D/loaders/SKELLoader');
const WMOLoader = require('../3D/loaders/WMOLoader');
const M2Exporter = require('../3D/exporters/M2Exporter');
const DBModelFileData = require('../db/caches/DBModelFileData');
const DBCreatures = require('../db/caches/DBCreatures');
const DBItemDisplays = require('../db/caches/DBItemDisplays');
const ApiError = require('./api-error');
const { get_page_params } = require('./params');
const { search, suggest, get_page, format_float } = require('./search');
const { get_game } = require('./game');
const { MODEL_EXPORT_PARAMS, export_items, get_export_options } = require('./export-session');

const { MODEL_TYPE_M2, MODEL_TYPE_M3, MODEL_TYPE_WMO, EXPORT_EXTENSIONS } = model_utils;

const TYPE_NAMES = new Map([[MODEL_TYPE_M2, 'M2'], [MODEL_TYPE_M3, 'M3'], [MODEL_TYPE_WMO, 'WMO']]);

const CHUNK_MVER = 0x4D564552;
const CHUNK_MOHD = 0x4D4F4844;

const MODEL_PARAM = { type: ['string', 'integer'], description: 'File name of a model in the game, such as creature/murloc/murloc.m2, or its file data ID. See search_models.' };

const get_base_name = file => path.basename(file, path.extname(file));

let loaded_game = null;

/**
 * Load the data tables which are needed for models.
 * @param {{ on_progress: function }} context
 */
const load_data = async (context) => {
	const game = get_game();
	if (loaded_game === game)
		return;

	const steps = [
		['Loading model file data...', () => DBModelFileData.initializeModelFileData()],
		['Loading unknown models...', () => core.view.config.enableUnknownFiles && listfile.loadUnknownModels()],
		['Loading item displays...', () => DBItemDisplays.initializeItemDisplays()],
		['Loading creature data...', () => DBCreatures.initializeCreatureData()]
	];

	// this also keeps the user from opening a tab which loads the same.
	core.showLoadingScreen(steps.length);

	try {
		for (const [message, run] of steps) {
			context.on_progress({ message });
			await core.progressLoadingScreen(message);
			await run();
		}

		loaded_game = game;
	} finally {
		core.hideLoadingScreen();
	}
};

/**
 * Get the type of a model from its contents.
 * @param {BufferWrapper} data
 * @param {string} name - What to call it in errors
 * @returns {Symbol}
 */
const get_model_type = (data, name) => {
	const type = model_utils.detect_model_type(data);
	if (type !== MODEL_TYPE_WMO)
		return type;

	// everything else is assumed to be a WMO, which starts with its version and then a header.
	const [magic, , , header] = data.byteLength >= 16 ? data.readUInt32LE(4) : [];
	data.seek(0);

	if (magic !== CHUNK_MVER)
		throw new ApiError('INVALID', name + ' is not a model.');

	if (header !== CHUNK_MOHD)
		throw new ApiError('INVALID', name + ' is only a part of a building. Use the model without a number at the end of its name.');

	return type;
};

/**
 * @typedef {object} Model
 * @property {number} file_data_id
 * @property {string} file
 * @property {Symbol} type
 * @property {BufferWrapper} data
 */

/**
 * Read a model.
 * @param {string|number} reference - File name or file data ID
 * @returns {Promise<Model>}
 */
const read_model = async (reference) => {
	const casc = get_game();

	const is_id = typeof reference === 'number' || /^\s*\d+\s*$/.test(reference);
	const { file_path, file_data_id } = is_id ? { file_data_id: Number(reference) } : listfile.parseFileEntry(reference.trim());
	const id = file_data_id ?? listfile.getByFilename(file_path);

	if (id === undefined || !casc.fileExists(id)) {
		const suggestions = is_id ? [] : suggest(core.view.listfileModels.map(listfile.stripFileEntry), get_base_name(file_path), get_base_name);
		throw new ApiError('NOT_FOUND', 'There is no file ' + reference + ' in this version of the game.', suggestions.length > 0 ? { suggestions } : {});
	}

	const data = await casc.getFile(id);
	const name = listfile.getByID(id);
	const type = get_model_type(data, name ?? 'File ' + id);

	// exporters go by the extension, which can be wrong for files with an unknown name.
	const extension = model_utils.get_model_extension(type);
	const file = name === undefined ? listfile.formatUnknownFile(id, extension) : ExportHelper.replaceExtension(name, extension);

	return { file_data_id: id, file: ExportHelper.win32ToPosix(file), type, data };
};

const get_file_name = (file_data_id) => listfile.getByID(file_data_id) ?? listfile.formatUnknownFile(file_data_id);

const format_bounds = (min, max) => ({ min: min.map(format_float), max: max.map(format_float) });

const get_displays = (file_data_id) => {
	return DBCreatures.getCreatureDisplaysByFileDataID(file_data_id) ?? DBItemDisplays.getItemDisplaysByFileDataID(file_data_id) ?? [];
};

const describe_skin = ({ id, display }) => ({
	name: id,
	display_id: display.ID,
	textures: display.textures.filter(id => id > 0).map(get_file_name)
});

/**
 * Find a skin of a model.
 * @param {Model} model
 * @param {string|number} reference - Name or ID of a display
 * @returns {{ id: string, label: string, display: object }}
 */
const find_skin = (model, reference) => {
	const displays = get_displays(model.file_data_id);
	const display_id = Number(reference);

	// only one display is listed for each texture, so ask for this one.
	const skin = model_utils.get_skins(model.file_data_id, displays, display_id).find(skin => skin.display.ID === display_id)
		?? model_utils.get_skins(model.file_data_id, displays).find(skin => skin.id.toLowerCase() === String(reference).toLowerCase());

	if (skin === undefined) {
		const names = model_utils.get_skins(model.file_data_id, displays).map(skin => skin.id);
		throw new ApiError('NOT_FOUND', model.file + ' has no skin ' + reference + '.', { skins: get_page(names, { limit: 20 }) });
	}

	return skin;
};

/**
 * Get the animations of an M2, which can also be in its skeleton.
 * @param {M2Loader} m2
 * @returns {Promise<object[]>}
 */
const get_animations = async (m2) => {
	const sources = [];
	let skeleton_id = m2.skeletonFileID;

	while (skeleton_id > 0) {
		const skeleton = new SKELLoader(await get_game().getFile(skeleton_id));
		await skeleton.load();

		sources.push(skeleton.animations ?? []);
		skeleton_id = skeleton.parent_skel_file_id;
	}

	if (sources.length === 0)
		sources.push(m2.animations ?? []);

	const animations = new Map();
	for (const { id, variationIndex, duration } of sources.flat()) {
		const animation = animations.get(id);
		if (animation === undefined)
			animations.set(id, { name: AnimMapper.get_anim_name(id), id, milliseconds: duration, variations: new Set([variationIndex]) });
		else
			animation.variations.add(variationIndex);
	}

	return [...animations.values()].sort((a, b) => a.id - b.id).map(animation => ({ ...animation, variations: animation.variations.size }));
};

const describe_m2 = async (model, page) => {
	const m2 = new M2Loader(model.data);
	await m2.load();

	const skin = await m2.getSkin(0);
	const geosets = new Map();

	for (const [index, mesh] of skin.subMeshes.entries()) {
		const geoset = geosets.get(mesh.submeshID);
		const triangles = mesh.triangleCount / 3;

		if (geoset === undefined)
			geosets.set(mesh.submeshID, { id: mesh.submeshID, name: GeosetMapper.getGeosetName(index, mesh.submeshID), is_default: GeosetMapper.isDefaultGeoset(mesh.submeshID), triangles });
		else
			geoset.triangles += triangles;
	}

	const textures = m2.textures.filter((texture, index) => m2.textureTypes[index] === 0 && texture.fileDataID > 0);

	return {
		vertices: m2.vertices.length / 3,
		bounds: format_bounds(m2.boundingBox.min, m2.boundingBox.max),
		skins: get_page(model_utils.get_skins(model.file_data_id, get_displays(model.file_data_id)), page, describe_skin),
		geosets: get_page([...geosets.values()], page),
		animations: get_page(await get_animations(m2), page),
		textures: get_page([...new Set(textures.map(texture => get_file_name(texture.fileDataID)))], page)
	};
};

const describe_m3 = async (model, page) => {
	const m3 = new M3Loader(model.data);
	await m3.load();

	return {
		vertices: m3.vertices.length / 3,
		geosets: get_page(m3.geosets, page, (geoset, index) => ({
			id: index,
			name: m3.stringBlock?.toString('utf8', geoset.nameCharStart, geoset.nameCharStart + geoset.nameCharCount)
		}))
	};
};

/**
 * Load the main file of a building.
 * @param {Model} model
 * @returns {Promise<WMOLoader>}
 */
const load_wmo = async (model) => {
	const wmo = new WMOLoader(model.data, model.file, true);
	await wmo.load();
	model.data.seek(0);
	return wmo;
};

/**
 * Get the groups of a building, with the names that they are exported with.
 * @param {WMOLoader} wmo
 * @returns {Promise<Array<{ id: number, name: string, vertices: number, bounds: object }>>}
 */
const get_wmo_groups = async (wmo) => {
	const groups = [];
	for (let id = 0; id < wmo.groupCount; id++) {
		const group = await wmo.getGroup(id);
		groups.push({
			id,
			name: wmo.groupNames?.[group.nameOfs] || 'Group ' + id,
			vertices: (group.vertices?.length ?? 0) / 3,
			bounds: format_bounds(group.boundingBox1, group.boundingBox2)
		});
	}

	return groups;
};

const describe_wmo = async (model, page) => {
	const wmo = await load_wmo(model);

	return {
		bounds: format_bounds(wmo.boundingBox1, wmo.boundingBox2),
		groups: get_page(await get_wmo_groups(wmo), page),
		doodad_sets: get_page(wmo.doodadSets ?? [], page, (set, index) => ({ id: index, name: set.name, doodads: set.doodadCount }))
	};
};

/**
 * Get a mask for lists where everything has an ID and possibly a name.
 * @param {string} label - What to call the list in errors
 * @param {Array<{ id: number, name?: string }>} entries
 * @param {Array<string|number>} wanted
 * @returns {Array<{ id: number, checked: boolean }>}
 */
const get_mask = (label, entries, wanted) => {
	const is_match = (entry, reference) => String(entry.id) === String(reference) || entry.name?.toLowerCase() === String(reference).toLowerCase();
	const missing = wanted.find(reference => !entries.some(entry => is_match(entry, reference)));

	if (missing !== undefined) {
		const available = [...new Set(entries.map(({ id, name }) => name === undefined ? id : id + ' (' + name + ')'))];
		throw new ApiError('INVALID', label + ' ' + missing + ' does not exist.', { available: get_page(available, { limit: 50 }) });
	}

	return entries.map(entry => ({ ...entry, checked: wanted.some(reference => is_match(entry, reference)) }));
};

const reject_params = (model, params, names) => {
	const name = names.find(name => params[name] !== undefined && params[name] !== false);
	if (name !== undefined)
		throw new ApiError('INVALID', name + ' cannot be used for ' + TYPE_NAMES.get(model.type) + ' models such as ' + model.file + '.');
};

/**
 * Choose what an M2 looks like. This is the same as in the preview, where the skin
 * also decides which geosets are visible.
 * @param {Model} model
 * @param {ExportSession} session
 * @param {{ skin?: object, skins?: object[], geosets?: number[] }} choice
 * @returns {Promise<object>} options for export_model()
 */
const get_m2_options = async (model, session, { skin, skins, geosets }) => {
	const m2_exporter = new M2Exporter(model.data, [], model.file_data_id);
	let geoset_mask = await m2_exporter.getDefaultGeosets();
	model.data.seek(0);

	if (geosets !== undefined)
		geoset_mask = get_mask('Geoset', geoset_mask.map(({ id }) => ({ id })), geosets);
	else if (skin !== undefined)
		model_utils.apply_skin_geosets(geoset_mask, skin.display);

	if (session.format !== 'STL' && core.config.modelsExportTextures) {
		const types = m2_exporter.m2.textureTypes.filter(type => type > 0);

		if (skin === undefined && types.some(type => get_display_texture_index(type) !== -1))
			recorder.warn('The textures of this model depend on the creature or item which it is used for, but none are known, so it does not have them.');

		if (types.some(type => get_display_texture_index(type) === -1))
			recorder.warn('Some textures of this model are made for each character, so it does not have them. NPCs have theirs if they are exported with export_creatures.');
	}

	// skins in the same file each have geosets of their own.
	return skins?.length > 1
		? { skins, selected_skin: skin?.id }
		: { variant_textures: skin?.display.textures, geoset_mask };
};

/**
 * Export a model.
 * @param {ExportSession} session
 * @param {Model} model
 * @param {object} choice
 * @param {string} [choice.file] - File name to export it with, if this is not that of the model
 * @param {object} [choice.skin] - Skin that is shown at first
 * @param {object[]} [choice.skins] - All skins to include in a .blend file
 * @param {number[]} [choice.geosets]
 * @param {Array<string|number>} [choice.groups]
 * @param {Array<string|number>} [choice.doodad_sets]
 * @param {number} [choice.scale]
 */
const export_model = async (session, model, choice) => {
	const { format, helper, blend, export_paths } = session;
	const file = choice.file ?? model.file;
	const options = {};

	session.claim(format === 'RAW' ? file : ExportHelper.replaceExtension(file, EXPORT_EXTENSIONS[format]));

	if (format !== 'RAW') {
		if (model.type === MODEL_TYPE_M2) {
			Object.assign(options, await get_m2_options(model, session, choice));
		} else if (model.type === MODEL_TYPE_WMO && (choice.groups || choice.doodad_sets)) {
			const wmo = await load_wmo(model);

			if (choice.groups)
				options.wmo_group_mask = get_mask('Group', await get_wmo_groups(wmo), choice.groups).map(group => ({ ...group, groupIndex: group.id }));

			if (choice.doodad_sets)
				options.wmo_set_mask = get_mask('Doodad set', (wmo.doodadSets ?? []).map((set, index) => ({ id: index, name: set.name })), choice.doodad_sets);
		}
	} else if (model.type === MODEL_TYPE_M2) {
		options.variant_textures = choice.skin?.display.textures;
	}

	await model_utils.export_model({
		core,
		data: model.data,
		file_data_id: model.file_data_id,
		file_name: model.file,
		format,
		export_path: ExportHelper.getExportPath(file),
		helper,
		file_manifest: [],
		export_paths,
		blend,
		scale: choice.scale,
		...options
	});
};

const search_models = {
	title: 'Search models',
	description: 'Find models by words in their file names. M2 are creatures, items, plants and other objects, WMO are buildings. For creatures by the name they have in the game, use search_creatures.',
	params: {
		type: 'object',
		properties: {
			query: { type: 'string', default: '', description: 'Words which all have to be in the file name, such as "murloc" or "human farm wmo".' },
			type: { type: 'string', enum: ['M2', 'M3', 'WMO'], description: 'Only find models of this type.' },
			...get_page_params(25, 500)
		}
	},

	run: async (params) => {
		get_game();

		const models = core.view.listfileModels.map(listfile.parseFileEntry);
		const extension = params.type === undefined ? '' : '.' + params.type.toLowerCase();

		const matches = search(
			models.filter(({ file_path }) => file_path.endsWith(extension) && !constants.LISTFILE_MODEL_FILTER.test(file_path)),
			params.query,
			entry => entry.file_path,
			entry => get_base_name(entry.file_path)
		);

		const { total, items } = get_page(matches, params, ({ file_path, file_data_id }) => ({ file: file_path, file_data_id }));
		return { total, models: items };
	}
};

const describe_model = {
	title: 'Describe a model',
	description: 'Get details about a model: the skins to choose from, geosets (parts that can be hidden), animations, and for buildings the groups and doodad sets. Bounds are in yards, with Z pointing up.',
	params: {
		type: 'object',
		properties: {
			model: MODEL_PARAM,
			...get_page_params(50, 1000)
		},
		required: ['model']
	},

	run: async (params, context) => {
		get_game();
		await load_data(context);

		const model = await read_model(params.model);
		const describe = { M2: describe_m2, M3: describe_m3, WMO: describe_wmo }[TYPE_NAMES.get(model.type)];

		return {
			file: model.file,
			file_data_id: model.file_data_id,
			type: TYPE_NAMES.get(model.type),
			...await describe(model, params)
		};
	}
};

const export_models = {
	title: 'Export models',
	changes: 'files',
	description: 'Export models to files. Each one is reported separately, so check which of them are ok and whether there are warnings.',
	params: {
		type: 'object',
		properties: {
			models: {
				type: 'array',
				minItems: 1,
				maxItems: 500,
				items: {
					type: 'object',
					properties: {
						model: MODEL_PARAM,
						skin: { type: ['string', 'integer'], description: 'Name or display ID of a skin from describe_model, which is then part of the file name. The first one if left out.' },
						all_skins: { type: 'boolean', default: false, description: 'Include all skins in the same file, with a menu in Blender to choose between them. Only for BLEND.' },
						geosets: { type: 'array', items: { type: 'integer' }, description: 'IDs of the only geosets to export. Those which belong to the skin if left out.' },
						groups: { type: 'array', items: { type: ['string', 'integer'] }, description: 'Names or IDs of the only groups of a building to export. All of them if left out.' },
						doodad_sets: { type: 'array', items: { type: ['string', 'integer'] }, description: 'Names or IDs of the doodad sets to export with a building, which are its furniture and decoration. None of them if left out.' }
					},
					required: ['model']
				}
			},
			...MODEL_EXPORT_PARAMS
		},
		required: ['models', 'format']
	},

	run: async (params, context) => {
		get_game();
		await load_data(context);

		if (params.format !== 'BLEND' && params.models.some(item => item.all_skins))
			throw new ApiError('INVALID', 'all_skins requires the format BLEND.');

		const report = await export_items(params, params.models, item => ({ model: item.model }), context, async (item, session) => {
			const model = await read_model(item.model);
			const details = { file_data_id: model.file_data_id };

			if (model.type !== MODEL_TYPE_WMO)
				reject_params(model, item, ['groups', 'doodad_sets']);

			if (model.type !== MODEL_TYPE_M2) {
				reject_params(model, item, ['skin', 'all_skins', 'geosets']);
				await export_model(session, model, item);
				return details;
			}

			if (item.all_skins && item.geosets)
				throw new ApiError('INVALID', 'geosets cannot be used with all_skins, as each skin has its own.');

			const skins = model_utils.get_skins(model.file_data_id, get_displays(model.file_data_id));
			const skin = item.skin === undefined ? skins[0] : find_skin(model, item.skin);
			const all_skins = item.all_skins ? skins.map(entry => entry.id === skin?.id ? skin : entry) : undefined;

			// only name files after a skin that was asked for, like the models tab does.
			const file = item.skin !== undefined && !item.all_skins && params.format !== 'RAW' ? model_utils.get_skinned_file_name(model.file, skin.id) : undefined;

			await export_model(session, model, { file, skin, skins: all_skins, geosets: item.geosets });

			if (skin !== undefined)
				details.skin = skin.id;

			if (item.all_skins)
				details.skins = skins.length;

			return details;
		});

		return { ...report, options: get_export_options(params.options) };
	}
};

module.exports = {
	MODEL_TYPE_M2,
	TYPE_NAMES,
	read_model,
	describe_skin,
	export_model,
	operations: { search_models, describe_model, export_models }
};
