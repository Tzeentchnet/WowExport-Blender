/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const core = require('../core');
const listfile = require('../casc/listfile');
const M2Exporter = require('../3D/exporters/M2Exporter');
const DBCreatures = require('../db/caches/DBCreatures');
const DBCreatureList = require('../db/caches/DBCreatureList');
const DBCreatureDisplayExtra = require('../db/caches/DBCreatureDisplayExtra');
const creature_model = require('../ui/creature-model');
const model_utils = require('../ui/model-viewer-utils');
const { get_slot_name } = require('../wow/EquipmentSlots');
const ApiError = require('./api-error');
const { get_page_params } = require('./params');
const { search, suggest, get_page, format_float } = require('./search');
const { get_game } = require('./game');
const { RIGGED_FORMATS, MODEL_OPTIONS, MODEL_EXPORT_PARAMS, CONTENTS_DESCRIPTION, get_options_param, export_items, get_export_options } = require('./export-session');
const pictures = require('./pictures');
const { MODEL_TYPE_M2, TYPE_NAMES, read_model, describe_skin, export_model, draw_model } = require('./models');
const { find_mount_or_pet, describe_mount_or_pet, describe_looks } = require('./mounts-and-pets');

// models do not have a size of their own, as it can be different for each creature that uses them.
const CREATURE_OPTIONS = {
	...MODEL_OPTIONS,
	creature_scale: { settings: ['modelsExportCreatureScale'], formats: RIGGED_FORMATS, description: 'Give creatures the size that they have in the game, in GLTF, GLB and BLEND files.' }
};

const CREATURE_PARAM = { type: ['string', 'integer'], description: 'ID of a creature, or its full name if there is only one with this name, see search_creatures. For mounts and pets, what search_mounts_and_pets returns, such as mount:363.' };

const INCOMPLETE_NOTE = 'Many ordinary creatures are only known to the servers of the game, but their models can still be found with search_models. Mounts and pets are found with search_mounts_and_pets.';

let loaded_game = null;
let get_creature_file = null;

/**
 * Load the data tables which are needed for creatures.
 * @param {{ on_progress: function }} context
 */
const load_data = async (context) => {
	const game = get_game();
	if (loaded_game === game)
		return;

	// this also keeps the user from opening a tab which loads the same.
	core.showLoadingScreen(creature_model.LOAD_STEPS);

	try {
		await creature_model.load_data(async message => {
			context.on_progress({ message });
			await core.progressLoadingScreen(message);
		});
	} finally {
		core.hideLoadingScreen();
	}

	get_creature_file = creature_model.create_file_namer('creatures', DBCreatureList.get_all_creatures().values());
	loaded_game = game;
};

// mounts and pets have a kind, unlike creatures which were found by their own ID or name.
const get_file_name = (creature) => creature.kind ? creature_model.get_mount_or_pet_file(creature) : get_creature_file(creature);

const get_details = (creature) => creature.kind ? { name: creature.name } : { id: creature.id, name: creature.name };

const get_extra = (creature) => {
	const extra_id = DBCreatures.getDisplayInfo(creature.displayID)?.extendedDisplayInfoID;
	return extra_id > 0 ? DBCreatureDisplayExtra.get_extra(extra_id) : undefined;
};

const get_model_id = (creature) => {
	if (DBCreatures.getDisplayInfo(creature.displayID)?.extendedDisplayInfoID > 0) {
		const extra = get_extra(creature);
		return extra && creature_model.get_npc_model(extra).file_data_id;
	}

	return DBCreatures.getFileDataIDByDisplayID(creature.displayID);
};

const describe_creature_entry = (creature) => ({
	id: creature.id,
	name: creature.name,
	display_id: creature.displayID,
	is_npc: get_extra(creature) !== undefined
});

/**
 * Find a creature.
 * @param {string|number} reference - ID or name, or a reference to a mount or pet
 * @param {{ on_progress: function }} context
 * @returns {Promise<object>}
 */
const find_creature = async (reference, context) => {
	const mount_or_pet = await find_mount_or_pet(reference, context);
	if (mount_or_pet !== undefined)
		return mount_or_pet;

	const creatures = DBCreatureList.get_all_creatures();
	const creature = creatures.get(Number(reference));
	if (creature !== undefined)
		return creature;

	const name = String(reference).trim().toLowerCase();
	const matches = [...creatures.values()].filter(entry => entry.name.toLowerCase() === name);

	if (matches.length === 0) {
		const suggestions = typeof reference === 'number' ? [] : suggest(new Set([...creatures.values()].map(entry => entry.name)), name);
		throw new ApiError('NOT_FOUND', 'The files of the game have no creature ' + reference + '. ' + INCOMPLETE_NOTE, suggestions.length > 0 ? { suggestions } : {});
	}

	// it does not matter which one is used if they all look the same.
	if (new Set(matches.map(entry => entry.displayID + ':' + entry.always_items)).size > 1)
		throw new ApiError('AMBIGUOUS', 'There are several creatures named ' + reference + ', use the ID of one of them.', { creatures: get_page(matches, { limit: 20 }, describe_creature_entry) });

	return matches[0];
};

const find_creature_with_model = async (reference, context) => {
	const creature = await find_creature(reference, context);
	const file_data_id = get_model_id(creature);
	if (!file_data_id)
		throw new ApiError('NOT_FOUND', creature.name + ' (' + reference + ') has no model.');

	return { creature, file_data_id };
};

/**
 * Describe a look of a mount or pet, which can also have a model of its own.
 * @param {number} display_id
 * @returns {{ display_id: number, model: string|undefined, skin: string|undefined }}
 */
const describe_look = (display_id) => {
	const look = { displayID: display_id };
	const file_data_id = get_model_id(look);

	return {
		display_id,
		model: file_data_id && listfile.getByID(file_data_id),
		skin: file_data_id && get_extra(look) === undefined ? creature_model.get_creature_skins(look, file_data_id).skin?.id : undefined
	};
};

const export_npc = async (session, model, creature, file) => {
	const { format, helper, export_paths, blend } = session;
	const extension = format === 'RAW' ? '.m2' : model_utils.EXPORT_EXTENSIONS[format];
	const out = session.claim(file + extension);

	if (format === 'RAW') {
		await new M2Exporter(model.data, [], model.file_data_id).exportRaw(out, helper, []);
		await export_paths?.writeLine(out);
		return;
	}

	const { exporter, dispose } = await creature_model.create_npc_exporter({
		gl_context: pictures.get_gl_context('NPCs which look like player characters can only be exported inside of the application.'),
		data: model.data,
		file_data_id: model.file_data_id,
		chr_model_id: get_npc_model(creature).chr_model_id,
		creature,
		format
	});

	try {
		await creature_model.export_npc(exporter, out, format, helper, [], blend);
		await export_paths?.writeLine('M2_' + format + ':' + out);
	} finally {
		dispose();
	}
};

const get_npc_model = (creature) => creature_model.get_npc_model(get_extra(creature));

const get_own_skins = (creature, model) => model.type === MODEL_TYPE_M2 ? creature_model.get_creature_skins(creature, model.file_data_id) : { skins: [] };

const draw_creature = async (creature, model, size) => {
	if (get_extra(creature) === undefined)
		return await draw_model(model, { skin: get_own_skins(creature, model).skin }, size);

	const npc = await creature_model.load_npc({ gl_context: pictures.get_picture_context(), ...get_npc_model(creature), creature });

	try {
		return await pictures.draw_m2(npc, size);
	} finally {
		npc.dispose();
	}
};

const search_creatures = {
	title: 'Search creatures',
	description: 'Find creatures and NPCs by words in the name they have in the game. The name is in the language of the game that is open. Those with is_npc look like player characters and wear equipment. ' + INCOMPLETE_NOTE,
	params: {
		type: 'object',
		properties: {
			query: { type: 'string', minLength: 1, description: 'Words which all have to be in the name, such as "murloc forager".' },
			...get_page_params(25, 500)
		},
		required: ['query']
	},

	run: async (params, context) => {
		get_game();
		await load_data(context);

		const matches = search(DBCreatureList.get_all_creatures().values(), params.query, creature => creature.name);
		const { total, items } = get_page(matches, params, describe_creature_entry);
		return { total, creatures: items };
	}
};

const describe_creature = {
	title: 'Describe a creature',
	description: 'Get details about a creature, mount or pet: its model, skin and size, the equipment that an NPC wears, or all looks of a mount or pet which has several. Use describe_model for more about its model.',
	params: { type: 'object', properties: { creature: CREATURE_PARAM }, required: ['creature'] },

	run: async (params, context) => {
		get_game();
		await load_data(context);

		const { creature, file_data_id } = await find_creature_with_model(params.creature, context);
		const model = await read_model(file_data_id);
		const entry = creature.kind ? {
			...describe_mount_or_pet(creature),
			description: creature.description || undefined,
			looks: describe_looks(creature, describe_look),
			display_id: creature.displayID,
			is_npc: get_extra(creature) !== undefined
		} : describe_creature_entry(creature);

		const result = {
			...entry,
			model: { file: model.file, file_data_id, type: TYPE_NAMES.get(model.type) },
			scale: format_float(DBCreatures.getDisplayInfo(creature.displayID)?.scale ?? 1)
		};

		const extra = get_extra(creature);
		if (extra === undefined) {
			const { skins, skin } = creature_model.get_creature_skins(creature, file_data_id);
			return { ...result, skin: skin && describe_skin(skin), skin_count: skins.length };
		}

		const equipment = creature_model.build_creature_equipment(DBCreatures.getDisplayInfo(creature.displayID).extendedDisplayInfoID, creature) ?? new Map();
		return {
			...result,
			race_id: extra.DisplayRaceID,
			sex: extra.DisplaySexID === 0 ? 'male' : 'female',
			equipment: [...equipment].map(([slot_id, entry]) => ({ slot: get_slot_name(slot_id) ?? 'Slot ' + slot_id, display_id: entry.display_id, item_id: entry.item_id }))
		};
	}
};

const preview_creatures = {
	title: 'Look at creatures',
	description: 'Get a picture of up to 16 creatures, NPCs, mounts and pets the way they look in the game, with their number and name below them, to choose between them without exporting any. All of them are drawn as large as possible, so this does not show which is larger.',
	params: {
		type: 'object',
		properties: {
			creatures: { type: 'array', minItems: 1, maxItems: pictures.MAX_ITEMS, items: CREATURE_PARAM }
		},
		required: ['creatures']
	},

	run: async (params, context) => {
		get_game();
		await load_data(context);

		return await pictures.create_picture(params.creatures, creature => ({ creature }), context, async (reference, size) => {
			const { creature, file_data_id } = await find_creature_with_model(reference, context);
			const model = await read_model(file_data_id);
			return { image: await draw_creature(creature, model, size), name: creature.name, details: { ...get_details(creature), model: model.file } };
		});
	}
};

const export_creatures = {
	title: 'Export creatures',
	changes: 'files',
	description: 'Export creatures, NPCs, mounts and pets to files, the way they look in the game. Each one is reported separately, so check which of them are ok and whether there are warnings. The files are named after them. ' + CONTENTS_DESCRIPTION,
	params: {
		type: 'object',
		properties: {
			creatures: {
				type: 'array',
				minItems: 1,
				maxItems: 500,
				items: {
					type: 'object',
					properties: {
						creature: CREATURE_PARAM,
						all_skins: { type: 'boolean', default: false, description: 'Include the skins of all creatures with the same model, with a menu in Blender to choose between them. Only for BLEND, and not for NPCs.' }
					},
					required: ['creature']
				}
			},
			...MODEL_EXPORT_PARAMS,
			options: get_options_param(CREATURE_OPTIONS)
		},
		required: ['creatures', 'format']
	},

	run: async (params, context) => {
		get_game();
		await load_data(context);

		if (params.format !== 'BLEND' && params.creatures.some(item => item.all_skins))
			throw new ApiError('INVALID', 'all_skins requires the format BLEND.');

		const report = await export_items(params, params.creatures, item => ({ creature: item.creature }), context, async (item, session) => {
			const { creature, file_data_id } = await find_creature_with_model(item.creature, context);
			const model = await read_model(file_data_id);
			const file = get_file_name(creature);
			const details = get_details(creature);

			if (get_extra(creature) !== undefined) {
				if (item.all_skins)
					throw new ApiError('INVALID', 'all_skins cannot be used for NPCs such as ' + creature.name + '.');

				await export_npc(session, model, creature, file);
				return details;
			}

			const { skins, skin } = get_own_skins(creature, model);
			await export_model(session, model, {
				file: file + model_utils.get_model_extension(model.type),
				skin,
				skins: item.all_skins ? skins : undefined,
				scale: creature_model.get_export_scale(creature.displayID)
			});

			if (skin !== undefined)
				details.skin = skin.id;

			if (item.all_skins)
				details.skins = skins.length;

			return details;
		}, { available_options: CREATURE_OPTIONS });

		return { ...report, ...get_export_options(params, CREATURE_OPTIONS) };
	}
};

module.exports = { operations: { search_creatures, describe_creature, preview_creatures, export_creatures } };
