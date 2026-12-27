/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const path = require('path');
const fsp = require('fs').promises;
const core = require('../core');
const log = require('../log');
const generics = require('../generics');
const recorder = require('../export-recorder');
const ExportHelper = require('../casc/export-helper');
const BlendExporter = require('../3D/exporters/BlendExporter');
const { UNITS, FRONTS, GAME_UNITS, GAME_FRONT } = require('../3D/ExportSpace');
const ApiError = require('./api-error');
const { get_page, round } = require('./search');

// models can consist of hundreds of files, for example if animations are exported as they are.
const MAX_LISTED_FILES = 100;
const MAX_LISTED_MATERIALS = 100;

const FOLDER_PARAM = { type: 'string', minLength: 1, description: 'Folder inside of the export directory to export to, such as my_project/creatures. The export directory itself if left out.' };
const OVERWRITE_PARAM = { type: 'boolean', description: 'Whether to replace files which already exist. The setting of the user if left out.' };

const RIGGED_FORMATS = ['BLEND', 'GLB', 'GLTF'];

// options for models, with the settings that they are used in place of and the formats which they are for.
const MODEL_OPTIONS = {
	textures: { settings: ['modelsExportTextures'], formats: [...RIGGED_FORMATS, 'OBJ', 'RAW'], description: 'Include textures.' },
	alpha: { settings: ['modelsExportAlpha'], formats: [...RIGGED_FORMATS, 'OBJ'], description: 'Include the alpha channel of textures.' },
	animations: {
		settings: ['modelsExportAnimations'],
		list_setting: 'modelsExportAnimationList',
		formats: RIGGED_FORMATS,
		description: 'Include animations, in GLTF, GLB and BLEND files. Either all of them, or a list of names from describe_model, such as ["Run", { "name": "Stand", "as": "idle" }]. If there are several with the same name, this is the first, and Stand_1 is the next.',
		schema: {
			type: ['boolean', 'array'],
			minItems: 1,
			items: {
				type: ['string', 'object'],
				minLength: 1,
				properties: {
					name: { type: 'string', minLength: 1, description: 'Name of the animation.' },
					as: { type: 'string', minLength: 1, description: 'Name to give it, which is used exactly like this.' }
				},
				required: ['name']
			}
		}
	},
	attachments: { settings: ['modelsExportAttachments'], formats: RIGGED_FORMATS, description: 'Include points where weapons, armor and effects are attached, in GLTF, GLB and BLEND files.' },
	cameras: { settings: ['modelsExportCameras'], formats: RIGGED_FORMATS, description: 'Include the cameras which the game uses for portraits, in GLTF, GLB and BLEND files.' },
	particles: { settings: ['modelsExportParticles'], formats: RIGGED_FORMATS, description: 'Include points with the settings of particle effects, in GLTF, GLB and BLEND files.' },
	simple_materials: { settings: ['exportSimpleMaterials'], formats: RIGGED_FORMATS, description: 'Give each surface a single texture and UV map, and no vertex colors, for software such as game engines. Reflections, moving textures, glows and other effects are left out, see left_out of the result. Materials which are still see-through or cut out are in see_through. For GLTF, GLB and BLEND files.' },
	collision: { settings: ['modelsExportCollision'], formats: [...RIGGED_FORMATS, 'OBJ', 'STL'], description: 'Include collision, as separate .phys files for OBJ and STL. Buildings can also have it with GLTF, GLB and BLEND.' },
	uv_layers: { settings: ['modelsExportUV2'], formats: ['OBJ'], description: 'Include additional UV layers in OBJ files. GLTF, GLB and BLEND files usually have them anyway.' },
	metadata: { settings: ['exportM2Meta', 'exportWMOMeta'], formats: ['OBJ'], description: 'Write what is known about the model to a .json file, if the format is OBJ.' },
	related_files: {
		settings: ['modelsExportSkin', 'modelsExportSkel', 'modelsExportBone', 'modelsExportAnim', 'modelsExportWMOGroups'],
		formats: ['RAW'],
		description: 'Include the files which a model consists of, such as its textures, skeleton and animations, if the format is RAW.'
	}
};

/**
 * Get the parameter for options, which can be turned on and off if they do not have a schema of their own.
 * @param {Object<string, { description: string, schema?: object }>} options
 * @returns {object}
 */
const get_options_param = (options) => ({
	type: 'object',
	description: 'What to include. The settings of the user apply to everything that is left out.',
	properties: Object.fromEntries(Object.entries(options).map(([key, { description, schema }]) => [key, { type: 'boolean', ...schema, description }]))
});

const MODEL_EXPORT_PARAMS = {
	format: {
		type: 'string',
		enum: ['BLEND', 'GLB', 'GLTF', 'OBJ', 'STL', 'RAW'],
		description: 'BLEND requires Blender 5.0 or newer. GLB and GLTF include skeletons, OBJ and STL do not. RAW are the files of the game.'
	},
	units: { type: 'string', enum: Object.keys(UNITS), description: 'Units of BLEND, GLB and GLTF files. The others always have those of the game, which are yards. The setting of the user if left out.' },
	front: { type: 'string', enum: Object.keys(FRONTS), description: 'Which way models face in BLEND, GLB and GLTF files, as an axis in Blender. The others always have that of the game, which is +X. In Blender and glTF it is usually -Y. The setting of the user if left out.' },
	folder: FOLDER_PARAM,
	overwrite: OVERWRITE_PARAM,
	options: get_options_param(MODEL_OPTIONS)
};

// this is what get_contents() adds to each result, for descriptions of operations.
const CONTENTS_DESCRIPTION = 'Results have the size of the files in bytes, and how many triangles, objects and materials they contain, with bounds in the units of the file and Z pointing up.';

/**
 * Get the directory for a folder of the user's export directory, which nothing is written outside of.
 * @param {string} [folder]
 * @returns {string}
 */
const get_directory = (folder) => {
	const root = path.resolve(core.view.config.exportDirectory);
	if (folder === undefined)
		return root;

	const directory = path.resolve(root, folder);
	const relative = path.relative(root, directory);

	if (path.isAbsolute(folder) || path.isAbsolute(relative) || relative.split(path.sep)[0] === '..' || /[<>:"|?*]/.test(folder))
		throw new ApiError('INVALID', 'folder has to be inside of the export directory, such as my_project/creatures');

	return directory;
};

/**
 * Get the animations to include, and what to call them.
 * @param {Array<string|{ name: string, as?: string }>} list
 * @returns {Array<{ name: string, as?: string }>}
 */
const get_animation_list = (list) => {
	const animations = list.map(entry => typeof entry === 'string' ? { name: entry } : entry);
	const find_repeated = names => names.find((name, i) => names.findIndex(other => other.toLowerCase() === name.toLowerCase()) !== i);

	const name = find_repeated(animations.map(({ name }) => name));
	if (name !== undefined)
		throw new ApiError('INVALID', 'options.animations has ' + name + ' more than once.');

	const new_name = find_repeated(animations.flatMap(({ as }) => as ?? []));
	if (new_name !== undefined)
		throw new ApiError('INVALID', 'options.animations gives the name ' + new_name + ' to more than one.');

	return animations;
};

/**
 * Get the settings for an export.
 * @param {{ folder?: string, overwrite?: boolean, units?: string, front?: string, options?: object }} params
 * @param {Object<string, { settings: string[] }>} available_options
 * @returns {object}
 */
const get_settings = ({ folder, overwrite, units, front, options = {} }, available_options) => {
	const settings = {
		exportDirectory: get_directory(folder),
		overwriteFiles: overwrite ?? core.view.config.overwriteFiles,
		exportUnits: units ?? core.view.config.exportUnits,
		exportFront: front ?? core.view.config.exportFront,

		// always export to a single file, so that there is one to return.
		modelsExportSplitGeosets: false,
		modelsExportSplitWMOGroups: false
	};

	for (const [key, value] of Object.entries(options)) {
		const { settings: names, list_setting } = available_options[key];
		const is_list = Array.isArray(value);

		for (const setting of names)
			settings[setting] = is_list || value;

		if (is_list)
			settings[list_setting] = get_animation_list(value);
	}

	return settings;
};

/**
 * Takes the place of ExportHelper for exporters, but reports to the caller rather than the user.
 */
class ExportProgress {
	constructor(count, on_progress) {
		this.count = count;
		this.on_progress = on_progress;
		this.index = 0;
		this.item = '';
		this.clearCurrentTask();
	}

	next(item) {
		this.item = item;
		this.index++;
		this.clearCurrentTask();
		this.report();
	}

	report() {
		const has_steps = this.value > -1 && this.max > -1;
		const task = this.task === null ? '' : ': ' + this.task + (has_steps ? ', ' + this.value + ' / ' + this.max : '');
		this.on_progress({ message: this.item + task, current: this.index, total: this.count });
	}

	isCancelled() {
		return core.view.exportCancelled;
	}

	setCurrentTaskName(name) {
		this.task = name;
		this.report();
	}

	setCurrentTaskMax(max) {
		this.max = max;
	}

	setCurrentTaskValue(value) {
		this.value = value;
		this.report();
	}

	clearCurrentTask() {
		this.task = null;
		this.max = -1;
		this.value = -1;
	}

	// tables are marked by what exports them, instead of throwing an error.
	mark(item, is_ok, message, stack) {
		if (is_ok)
			return;

		log.write('Failed to export %s: %s', item, stack ?? message);
		throw new ApiError('FAILED', message);
	}
}

const start_blender = async () => {
	let blend;
	try {
		blend = await BlendExporter.start();
	} catch (e) {
		log.write('Failed to start Blender: %s', e.message);
		throw new ApiError('NO_BLENDER', 'Blender could not be started: ' + e.message);
	}

	if (blend === null)
		throw new ApiError('NO_BLENDER', 'BLEND files require Blender 5.0 or newer. If it is installed, its folder can be set in the settings of the application.');

	return blend;
};

/**
 * Get how large files are, in bytes.
 * @param {Iterable<string>} files
 * @returns {Promise<number>}
 */
const get_file_size = async (files) => {
	const stats = await Promise.all([...files].map(file => fsp.stat(file).catch(() => null)));
	return stats.reduce((sum, stat) => sum + (stat?.size ?? 0), 0);
};

/**
 * Get numbers about what has been exported, from the files that belong together.
 * @param {ExportRecord} record
 * @param {string} output - The main one
 * @returns {object|undefined} undefined if nothing is known, as for files of the game
 */
const get_contents = ({ contents }, output) => {
	if (!contents.has(output))
		return undefined;

	const { triangles, objects, materials, collision_triangles, bounds } = contents.get(output);
	const get_other = ending => contents.get(ExportHelper.replaceExtension(output, ending));
	const collision = get_other('.phys.obj') ?? get_other('.phys.stl');

	return {
		triangles,
		objects,
		materials,
		collision_triangles: collision_triangles || collision?.triangles,
		placed_objects: get_other('_ModelPlacementInformation.csv')?.placed_objects || undefined,
		bounds: bounds ? { min: bounds.min.map(round), max: bounds.max.map(round) } : undefined
	};
};

/**
 * Get the names of materials which are not solid, without the kinds that there are none of.
 * @param {ExportRecord} record
 * @returns {Object<string, { total: number, items: string[] }>}
 */
const get_see_through = ({ see_through }) => {
	const kinds = Object.entries(see_through).filter(([, names]) => names.size > 0);
	return Object.fromEntries(kinds.map(([kind, names]) => [kind, get_page([...names], { limit: MAX_LISTED_MATERIALS })]));
};

/**
 * What is needed to export an item.
 * @typedef {object} ExportSession
 * @property {string} format
 * @property {ExportProgress} helper
 * @property {FileWriter|undefined} export_paths
 * @property {BlendExporter|null} blend
 * @property {function(string): string} claim - Get the full path of a file for the current item
 */

/**
 * Export items one after another. If one of them fails, the others are still exported.
 * @template T
 * @param {object} params
 * @param {string} params.format
 * @param {string} [params.folder]
 * @param {boolean} [params.overwrite]
 * @param {string} [params.units]
 * @param {string} [params.front]
 * @param {object} [params.options]
 * @param {T[]} items
 * @param {function(T): object} get_reference - How the caller refers to an item
 * @param {{ on_progress: function, signal?: AbortSignal }} context
 * @param {function(T, ExportSession): Promise<object>} export_item - Returns details for the result
 * @param {object} [options]
 * @param {Object<string, { settings: string[] }>} [options.available_options] - What params.options can have
 * @param {object} [options.settings] - Further settings to export with
 * @param {boolean} [options.can_import] - Whether these are files that the Blender extension can import
 * @returns {Promise<object>}
 */
const export_items = async (params, items, get_reference, context, export_item, { available_options = MODEL_OPTIONS, settings: further_settings = {}, can_import = true } = {}) => {
	const settings = { ...get_settings(params, available_options), ...further_settings };
	const outputs = new Set();
	const results = [];

	const helper = new ExportProgress(items.length, context.on_progress);
	const session = { format: params.format, helper, blend: null, export_paths: null, claim: null };

	const run_item = async (item) => {
		const reference = get_reference(item);
		helper.next(String(Object.values(reference)[0]));

		await recorder.record(async record => {
			const result = { ...reference, ok: true };
			let output;

			session.claim = file => {
				output = ExportHelper.getExportPath(file);
				if (outputs.has(output.toLowerCase()))
					throw new ApiError('INVALID', 'Something else has already been exported to ' + output + ', use another folder for this one.');

				return output;
			};

			try {
				const details = await export_item(item, session);

				// what was written until then is incomplete.
				if (helper.isCancelled())
					return;

				const is_written = record.files.has(output);
				if (!is_written && (settings.overwriteFiles || !await generics.fileExists(output)))
					throw new ApiError('FAILED', 'Nothing was exported.');

				outputs.add(output.toLowerCase());
				Object.assign(result, details, { output, file_size: await get_file_size([output]), contents: get_contents(record, output) });
				if (!is_written)
					result.already_existed = true;
			} catch (e) {
				if (helper.isCancelled())
					return;

				if (!(e instanceof ApiError))
					log.write('Failed to export %s: %s', helper.item, e.stack);

				result.ok = false;
				result.error = ApiError.from(e);
			}

			if (record.files.size > 0) {
				const { total, items } = get_page([...record.files], { limit: MAX_LISTED_FILES }, file => ExportHelper.win32ToPosix(path.relative(settings.exportDirectory, file)));
				result.files = { total, size: await get_file_size(record.files), items };
			}

			if (Object.keys(record.left_out).length > 0)
				result.left_out = record.left_out;

			const see_through = get_see_through(record);
			if (Object.keys(see_through).length > 0)
				result.see_through = see_through;

			if (record.warnings.length > 0)
				result.warnings = record.warnings;

			results.push(result);
		});
	};

	const cancel = () => core.view.exportCancelled = true;
	core.view.exportCancelled = context.signal?.aborted ?? false;
	context.signal?.addEventListener('abort', cancel);

	try {
		if (params.format === 'BLEND')
			session.blend = await start_blender();

		// lets the Blender extension import what was exported last.
		if (can_import)
			session.export_paths = core.openLastExportStream();

		await core.with_config(settings, async () => {
			for (const item of items) {
				if (helper.isCancelled())
					break;

				await run_item(item);
			}
		});
	} finally {
		context.signal?.removeEventListener('abort', cancel);
		await session.blend?.close();
		await session.export_paths?.close();
	}

	const failed = results.filter(result => !result.ok).length;
	log.write('Finished export for API (%d succeeded, %d failed, %d requested)', results.length - failed, failed, items.length);

	return {
		directory: settings.exportDirectory,
		format: params.format,
		exported: results.length - failed,
		failed,
		is_cancelled: core.view.exportCancelled,
		results
	};
};

/**
 * Get the options that something is exported with, which only includes those that make a
 * difference for its format. If others were asked for, the caller has to know that they did not.
 * @param {{ format: string, units?: string, front?: string, options?: object }} params
 * @param {Object<string, { settings: string[], formats: string[] }>} [available_options]
 * @param {string[]} [converted_formats] - Those which can have other units and another front than the game
 * @returns {{ units: string, front: string, options: object, ignored_options?: string[] }}
 */
const get_export_options = ({ format, options = {}, ...params }, available_options = MODEL_OPTIONS, converted_formats = RIGGED_FORMATS) => {
	const used = {};
	const ignored = [];

	for (const [key, { settings, formats }] of Object.entries(available_options)) {
		if (formats.includes(format))
			used[key] = options[key] ?? settings.every(setting => core.view.config[setting]);
		else if (options[key])
			ignored.push(key);
	}

	const { exportUnits: units, exportFront: front } = core.view.config;
	const space = converted_formats.includes(format)
		? { units: params.units ?? units, front: params.front ?? front }
		: { units: GAME_UNITS, front: GAME_FRONT };

	for (const [key, value] of Object.entries(space)) {
		if ((params[key] ?? value) !== value)
			ignored.push(key);
	}

	return { ...space, options: used, ...(ignored.length > 0 && { ignored_options: ignored }) };
};

module.exports = { FOLDER_PARAM, OVERWRITE_PARAM, RIGGED_FORMATS, MODEL_OPTIONS, MODEL_EXPORT_PARAMS, CONTENTS_DESCRIPTION, get_options_param, export_items, get_export_options, get_directory };
