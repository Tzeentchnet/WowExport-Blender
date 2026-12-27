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
const AnimationSelection = require('../3D/AnimationSelection');
const AttachmentMapper = require('../3D/AttachmentMapper');
const BoneMapper = require('../3D/BoneMapper');
const EventMapper = require('../3D/EventMapper');
const GeosetMapper = require('../3D/GeosetMapper');
const { get_display_texture_index } = require('../3D/ReplaceableTextures');
const M3Loader = require('../3D/loaders/M3Loader');
const { NO_GLOBAL_SEQUENCE } = require('../3D/loaders/M2Generics');
const WMOLoader = require('../3D/loaders/WMOLoader');
const M2Exporter = require('../3D/exporters/M2Exporter');
const M2RendererGL = require('../3D/renderers/M2RendererGL');
const M3RendererGL = require('../3D/renderers/M3RendererGL');
const WMORendererGL = require('../3D/renderers/WMORendererGL');
const DBModelFileData = require('../db/caches/DBModelFileData');
const DBCreatures = require('../db/caches/DBCreatures');
const DBItemDisplays = require('../db/caches/DBItemDisplays');
const ApiError = require('./api-error');
const { get_page_params } = require('./params');
const { get_page, format_float } = require('./search');
const { get_game } = require('./game');
const { find_file, search_files } = require('./files');
const { RIGGED_FORMATS, MODEL_EXPORT_PARAMS, export_items, get_export_options } = require('./export-session');
const pictures = require('./pictures');

const { MODEL_TYPE_M2, MODEL_TYPE_M3, MODEL_TYPE_WMO, EXPORT_EXTENSIONS } = model_utils;

const TYPE_NAMES = new Map([[MODEL_TYPE_M2, 'M2'], [MODEL_TYPE_M3, 'M3'], [MODEL_TYPE_WMO, 'WMO']]);

const CHUNK_MVER = 0x4D564552;
const CHUNK_MOHD = 0x4D4F4844;

const MODEL_PARAM = { type: ['string', 'integer'], description: 'File name of a model in the game, such as creature/murloc/murloc.m2, or its file data ID. See search_models.' };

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
		throw new ApiError('INVALID', name + ' is not a model.' + (name.endsWith('.blp') ? ' Textures can be exported with export_textures.' : ''));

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
	const { file_data_id, name } = find_file(reference, core.view.listfileModels);
	const data = await get_game().getFile(file_data_id);
	const type = get_model_type(data, name ?? 'File ' + file_data_id);

	// exporters go by the extension, which can be wrong for files with an unknown name.
	const extension = model_utils.get_model_extension(type);
	const file = name === undefined ? listfile.formatUnknownFile(file_data_id, extension) : ExportHelper.replaceExtension(name, extension);

	return { file_data_id, file: ExportHelper.win32ToPosix(file), type, data };
};

const get_file_name = (file_data_id) => listfile.getByID(file_data_id) ?? listfile.formatUnknownFile(file_data_id);

const round = value => Math.round(value * 1000) / 1000 + 0;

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
 * Get the animations that exports of an M2 have.
 * @param {M2Exporter} exporter
 * @returns {Promise<object[]>}
 */
const get_animations = async (exporter) => {
	const { animations } = await exporter.loadRig();
	const own = exporter.child_rig.animations;

	const result = new Map();
	for (const { id, variationIndex, duration } of animations ?? []) {
		const animation = result.get(id);
		if (animation !== undefined) {
			animation.variations++;
			continue;
		}

		// some races have their own version of an animation, which can be longer or shorter.
		const own_animation = own.find(e => e.id === id && e.variationIndex === variationIndex);
		result.set(id, { name: AnimMapper.get_anim_name(id), id, milliseconds: own_animation?.duration ?? duration, variations: 1 });
	}

	return [...result.values()].sort((a, b) => a.id - b.id);
};

/**
 * Get the times of each event of an animation, by its name.
 * @param {Array<{ id: string, time: number }>} events
 * @returns {object|undefined} undefined if there are none
 */
const describe_events = (events) => {
	const times = {};
	for (const { id, time } of events)
		(times[EventMapper.get_event_name(id)] ??= []).push(time);

	return events.length > 0 ? times : undefined;
};

/**
 * Get where a point of a model is at the start of an animation. At rest, points for a rider or
 * a shield are often far from where they are in the game.
 * @param {object[]} bones
 * @param {number} index - Bone that it belongs to
 * @param {number[]} position - Position at rest, with Y pointing up
 * @param {number} animation - Index of the animation
 * @returns {number[]} in yards, with Z pointing up like in the game
 */
const get_posed_position = (bones, index, position, animation) => {
	const get_value = (track, fallback) => (track.globalSeq === NO_GLOBAL_SEQUENCE ? track.values[animation] : track.values[0])?.[0] ?? fallback;

	for (let bone = bones[index]; bone !== undefined; bone = bones[bone.parentBone]) {
		const { pivot, translation, rotation, scale } = bone;
		const offset = get_value(translation, [0, 0, 0]);
		const factor = get_value(scale, scale.values[0]?.[0] ?? [1, 1, 1]);
		const [x, y, z, w] = get_value(rotation, [0, 0, 0, 1]);

		const [px, py, pz] = position.map((value, i) => (value - pivot[i]) * factor[i]);
		const [tx, ty, tz] = [2 * (y * pz - z * py), 2 * (z * px - x * pz), 2 * (x * py - y * px)];
		const rotated = [
			px + w * tx + y * tz - z * ty,
			py + w * ty + z * tx - x * tz,
			pz + w * tz + x * ty - y * tx
		];

		position = rotated.map((value, i) => value + pivot[i] + offset[i]);
	}

	const [x, y, z] = position;
	return [x, -z, y];
};

/**
 * Get what else exports of an M2 have for games.
 * @param {M2Exporter} exporter
 * @param {{ limit: number, offset?: number }} page
 * @returns {Promise<{ animations: object, bones: object, attachments: object }>}
 */
const describe_rig = async (exporter, page) => {
	const rig = await exporter.loadRig();

	// only the animations on this page are loaded, as there can be hundreds.
	const sorted = [...rig.animations].sort((a, b) => a.id - b.id || a.variationIndex - b.variationIndex);
	const { total, items } = get_page(sorted, page, animation => ({ name: AnimationSelection.get_animation_name(animation) }));
	const selection = new AnimationSelection(rig.animations, items);
	await exporter.loadAnimations(selection);

	const { animations, events } = exporter.getAnimations(selection);
	const get_bone_name = index => BoneMapper.get_bone_name(rig.bones[index].boneID, index, rig.bones[index].boneNameCRC);
	const bone_names = [...rig.bones.keys()].map(get_bone_name);

	return {
		animations: {
			total,
			items: animations.map((animation, index) => ({
				name: selection.chosen[index].name,
				id: animation.id,
				milliseconds: animation.duration,
				blend_in: animation.blendTimeIn,
				blend_out: animation.blendTimeOut || undefined,
				speed: round(animation.movespeed) || undefined,
				events: describe_events(events[index])
			}))
		},
		bones: {
			total: bone_names.length,
			named: get_page(bone_names.filter((name, index) => name !== 'bone_' + index), page)
		},
		attachments: get_page(exporter.getAttachments(), page, ({ id, bone, position }) => ({
			name: AttachmentMapper.get_attachment_name(id),
			bone: bone_names[bone],
			position: get_posed_position(rig.bones, bone, position, selection.stand).map(round)
		}))
	};
};

const describe_m2 = async (model, page) => {
	const exporter = new M2Exporter(model.data, [], model.file_data_id);
	const { m2 } = exporter;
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
		textures: get_page([...new Set(textures.map(texture => get_file_name(texture.fileDataID)))], page),
		...(page.details ? await describe_rig(exporter, page) : { animations: get_page(await get_animations(exporter), page) })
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
 * Choose the visible geosets of an M2. This is the same as in the preview, where they depend on
 * the skin.
 * @param {M2Exporter} m2_exporter
 * @param {{ skin?: object, geosets?: number[] }} choice
 * @returns {Promise<Array<{ id: number, checked: boolean }>>}
 */
const get_geoset_mask = async (m2_exporter, { skin, geosets }) => {
	const mask = await m2_exporter.getDefaultGeosets();
	if (geosets !== undefined)
		return get_mask('Geoset', mask.map(({ id }) => ({ id })), geosets);

	if (skin !== undefined)
		model_utils.apply_skin_geosets(mask, skin.display);

	return mask;
};

/**
 * Choose the visible groups and doodad sets of a building.
 * @param {WMOLoader} wmo
 * @param {{ groups?: Array<string|number>, doodad_sets?: Array<string|number> }} choice
 * @returns {Promise<{ groups: object[]|undefined, doodad_sets: object[]|undefined }>} undefined for what was not chosen
 */
const get_wmo_masks = async (wmo, { groups, doodad_sets }) => ({
	groups: groups && get_mask('Group', await get_wmo_groups(wmo), groups),
	doodad_sets: doodad_sets && get_mask('Doodad set', (wmo.doodadSets ?? []).map((set, index) => ({ id: index, name: set.name })), doodad_sets)
});

/**
 * Choose what an M2 looks like.
 * @param {Model} model
 * @param {ExportSession} session
 * @param {{ skin?: object, skins?: object[], geosets?: number[] }} choice
 * @returns {Promise<object>} options for export_model()
 */
const get_m2_options = async (model, session, { skin, skins, geosets }) => {
	const m2_exporter = new M2Exporter(model.data, [], model.file_data_id);
	const geoset_mask = await get_geoset_mask(m2_exporter, { skin, geosets });
	model.data.seek(0);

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
			const masks = await get_wmo_masks(await load_wmo(model), choice);
			options.wmo_group_mask = masks.groups?.map(group => ({ ...group, groupIndex: group.id }));
			options.wmo_set_mask = masks.doodad_sets;
		}

		if (model.type !== MODEL_TYPE_M2 && RIGGED_FORMATS.includes(format) && core.config.modelsExportAnimationList)
			recorder.warn('Models of the type %s have no animations.', TYPE_NAMES.get(model.type));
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

const draw_wmo = async (renderer, choice, size) => {
	const masks = await get_wmo_masks(renderer.wmo, choice);

	if (masks.groups) {
		for (const group of renderer.groupArray)
			group.checked = masks.groups[group.groupIndex].checked;

		renderer.updateGroups();
	}

	if (masks.doodad_sets) {
		for (const set of renderer.setArray)
			set.checked = masks.doodad_sets[set.index].checked;

		await renderer.updateSets();
	}

	return await pictures.draw_positions(await renderer.getVisiblePositions(), size, (...matrices) => renderer.render(...matrices));
};

/**
 * Draw a model the way it would be exported.
 * @param {Model} model
 * @param {object} choice - See export_model()
 * @param {number} size
 * @returns {Promise<HTMLCanvasElement>}
 */
const draw_model = async (model, choice, size) => {
	const { data, type, file } = model;
	const gl_context = pictures.get_picture_context();
	const geoset_mask = type === MODEL_TYPE_M2 ? await get_geoset_mask(new M2Exporter(data, [], model.file_data_id), choice) : [];
	data.seek(0);

	const renderer = type === MODEL_TYPE_WMO
		? new WMORendererGL(data, file, gl_context, false, false)
		: new (type === MODEL_TYPE_M2 ? M2RendererGL : M3RendererGL)(data, gl_context, false, false);

	try {
		await renderer.load();

		if (type === MODEL_TYPE_WMO)
			return await draw_wmo(renderer, choice, size);

		if (type === MODEL_TYPE_M3) {
			recorder.warn('Models of the type M3 are light blue in pictures, which do not show their textures.');
			return await pictures.draw_positions([renderer.m3.vertices ?? []], size, (...matrices) => renderer.render(...matrices));
		}

		for (const [index, { checked }] of geoset_mask.entries())
			renderer.draw_calls[index].visible = checked;

		if (choice.skin !== undefined)
			await renderer.applyReplaceableTextures(choice.skin.display);

		return await pictures.draw_m2({ renderer }, size);
	} finally {
		renderer.dispose();
	}
};

/**
 * Find the skins that a caller has chosen for a model, and check everything else that they chose.
 * @param {Model} model
 * @param {{ skin?: string|number, geosets?: number[], groups?: Array, doodad_sets?: Array, all_skins?: boolean }} item
 * @returns {{ skins: object[], skin: object|undefined }} without any if the model can't have them
 */
const get_chosen_skin = (model, item) => {
	if (model.type !== MODEL_TYPE_WMO)
		reject_params(model, item, ['groups', 'doodad_sets']);

	if (model.type !== MODEL_TYPE_M2) {
		reject_params(model, item, ['skin', 'all_skins', 'geosets']);
		return { skins: [], skin: undefined };
	}

	const skins = model_utils.get_skins(model.file_data_id, get_displays(model.file_data_id));
	return { skins, skin: item.skin === undefined ? skins[0] : find_skin(model, item.skin) };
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

		const { total, items } = search_files(models.filter(({ file_path }) => file_path.endsWith(extension) && !constants.LISTFILE_MODEL_FILTER.test(file_path)), params);
		return { total, models: items };
	}
};

const describe_model = {
	title: 'Describe a model',
	description: 'Get details about a model: the skins to choose from, geosets (parts that can be hidden), animations, and for buildings the groups and doodad sets. Bounds are in yards, with Z pointing up. With details, also attachment points, bones and events, for use in a game.',
	params: {
		type: 'object',
		properties: {
			model: MODEL_PARAM,
			details: { type: 'boolean', description: 'For M2 models, also get the names of bones, attachment points with their bone and their position when standing (attach_Shield is where the rider of a mount sits), and for animations the speed in yards per second, and blend times and events in milliseconds, without those which are 0. This lists each variation of an animation, with the name that options.animations has for it.' },
			...get_page_params(50, 1000)
		},
		required: ['model']
	},

	run: async (params, context) => {
		get_game();
		await load_data(context);

		const model = await read_model(params.model);
		const describe = { M2: describe_m2, M3: describe_m3, WMO: describe_wmo }[TYPE_NAMES.get(model.type)];
		if (model.type !== MODEL_TYPE_M2)
			reject_params(model, params, ['details']);

		return {
			file: model.file,
			file_data_id: model.file_data_id,
			type: TYPE_NAMES.get(model.type),
			...await describe(model, params)
		};
	}
};

// what is chosen for each model, both for exports and pictures.
const MODEL_CHOICES = {
	geosets: { type: 'array', items: { type: 'integer' }, description: 'IDs of the only geosets to include. Those which belong to the skin if left out.' },
	groups: { type: 'array', items: { type: ['string', 'integer'] }, description: 'Names or IDs of the only groups of a building to include. All of them if left out.' },
	doodad_sets: { type: 'array', items: { type: ['string', 'integer'] }, description: 'Names or IDs of the doodad sets to include with a building, which are its furniture and decoration. None of them if left out.' }
};

const preview_models = {
	title: 'Look at models',
	description: 'Get a picture of up to 16 models, with their number and file name below them, to choose between them without exporting any. To compare the skins of a model, list it once for each of them. All of them are drawn as large as possible, so this does not show which is larger. Particles are not part of it.',
	params: {
		type: 'object',
		properties: {
			models: {
				type: 'array',
				minItems: 1,
				maxItems: pictures.MAX_ITEMS,
				items: {
					type: 'object',
					properties: {
						model: MODEL_PARAM,
						skin: { type: ['string', 'integer'], description: 'Name or display ID of a skin from describe_model. The first one if left out.' },
						...MODEL_CHOICES
					},
					required: ['model']
				}
			}
		},
		required: ['models']
	},

	run: async (params, context) => {
		get_game();
		await load_data(context);

		return await pictures.create_picture(params.models, ({ model }) => ({ model }), context, async (item, size) => {
			const model = await read_model(item.model);
			const { skin } = get_chosen_skin(model, item);

			return {
				image: await draw_model(model, { ...item, skin }, size),
				name: path.basename(item.skin === undefined ? model.file : model_utils.get_skinned_file_name(model.file, skin.id)),
				details: { file_data_id: model.file_data_id, skin: skin?.id }
			};
		});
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
						...MODEL_CHOICES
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

			const { skins, skin } = get_chosen_skin(model, item);

			if (model.type !== MODEL_TYPE_M2) {
				await export_model(session, model, item);
				return details;
			}

			if (item.all_skins && item.geosets)
				throw new ApiError('INVALID', 'geosets cannot be used with all_skins, as each skin has its own.');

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

		return { ...report, ...get_export_options(params) };
	}
};

module.exports = {
	MODEL_TYPE_M2,
	TYPE_NAMES,
	read_model,
	describe_skin,
	export_model,
	draw_model,
	operations: { search_models, describe_model, preview_models, export_models }
};
