/*!
	Part of wow.export (https://github.com/Kruithne/wow.export), License: MIT
	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */

// Models of creatures as they are exported, which does not depend on the Creatures tab. Many
// of them are NPCs, which are made like the characters of players.
const core = require('../core');
const recorder = require('../export-recorder');
const ExportHelper = require('../casc/export-helper');
const BLPFile = require('../casc/blp');
const M2Exporter = require('../3D/exporters/M2Exporter');

const DBModelFileData = require('../db/caches/DBModelFileData');
const DBCreatures = require('../db/caches/DBCreatures');
const DBCreatureList = require('../db/caches/DBCreatureList');
const DBMountsAndPets = require('../db/caches/DBMountsAndPets');
const DBCharacterCustomization = require('../db/caches/DBCharacterCustomization');
const DBCreatureDisplayExtra = require('../db/caches/DBCreatureDisplayExtra');
const DBNpcEquipment = require('../db/caches/DBNpcEquipment');
const DBItemModels = require('../db/caches/DBItemModels');
const DBItemGeosets = require('../db/caches/DBItemGeosets');
const DBItemCharTextures = require('../db/caches/DBItemCharTextures');
const DBItems = require('../db/caches/DBItems');
const character_appearance = require('./character-appearance');
const character_model = require('./character-model');
const model_utils = require('./model-viewer-utils');

// number of times that load_data() reports what it is loading.
const LOAD_STEPS = 7;

/**
 * Load the data tables which are needed for creatures.
 * @param {function(string): Promise} on_progress - Called with what is being loaded
 */
const load_data = async (on_progress) => {
	await on_progress('Loading model file data...');
	await DBModelFileData.initializeModelFileData();

	await on_progress('Loading creature data...');
	await DBCreatures.initializeCreatureData();

	await on_progress('Loading character customization data...');
	await DBCharacterCustomization.ensureInitialized();

	await on_progress('Loading creature display extras...');
	await DBCreatureDisplayExtra.ensureInitialized();

	await on_progress('Loading NPC equipment data...');
	await DBNpcEquipment.ensureInitialized();

	await on_progress('Loading item data...');
	await DBItemModels.ensureInitialized();
	await DBItemGeosets.ensureInitialized();
	await DBItemCharTextures.ensureInitialized();
	await DBItems.ensureInitialized();

	await on_progress('Loading creature list...');
	await DBCreatureList.initialize_creature_list();
};

/**
 * Build equipment data for a character-model creature.
 * Returns Map<slot_id, { display_id, item_id? }> or null.
 */
const build_creature_equipment = (extra_display_id, creature) => {
	const equipment = new Map();

	// armor from NpcModelItemSlotDisplayInfo (display-ID-based)
	const npc_armor = DBNpcEquipment.get_equipment(extra_display_id);
	if (npc_armor) {
		for (const [slot_id, display_id] of npc_armor)
			equipment.set(slot_id, { display_id });
	}

	// weapons from Creature.AlwaysItem (item-ID-based)
	if (creature.always_items) {
		for (let i = 0; i < creature.always_items.length && i < 2; i++) {
			const item_id = creature.always_items[i];
			const slot_id = i === 0 ? 16 : 17;
			const display_id = DBItemModels.getDisplayId(item_id);
			if (display_id !== undefined)
				equipment.set(slot_id, { display_id, item_id });
		}
	}

	return equipment.size > 0 ? equipment : null;
};

/**
 * Get the size to export a creature with, which models do not have themselves.
 * @param {number} display_id
 * @returns {number}
 */
const get_export_scale = (display_id) => {
	return core.config.modelsExportCreatureScale ? DBCreatures.getDisplayInfo(display_id)?.scale ?? 1 : 1;
};

/**
 * Get the model of an NPC, which is that of its race.
 * @param {object} extra - extended display info of the creature
 * @returns {{ chr_model_id: number|undefined, file_data_id: number|undefined }}
 */
const get_npc_model = (extra) => {
	const chr_model_id = DBCharacterCustomization.get_chr_model_id(extra.DisplayRaceID, extra.DisplaySexID);
	const file_data_id = chr_model_id !== undefined ? DBCharacterCustomization.get_model_file_data_id(chr_model_id) : undefined;
	return { chr_model_id, file_data_id };
};

/**
 * Load the skin that some NPCs have in place of the one made from their customizations.
 * @param {object} extra - extended display info of the creature
 * @returns {Promise<BLPFile|null>}
 */
const load_baked_texture = async (extra) => {
	const bake_id = extra.HDBakeMaterialResourcesID || extra.BakeMaterialResourcesID;
	const file_data_id = bake_id > 0 ? DBCharacterCustomization.get_texture_file_data_id(bake_id) : undefined;
	if (!file_data_id)
		return null;

	try {
		return new BLPFile(await core.view.casc.getFile(file_data_id));
	} catch (e) {
		recorder.warn('Failed to load baked NPC texture %d: %s', file_data_id, e.message);
		return null;
	}
};

/**
 * Get who wears the equipment of an NPC.
 * @param {object} extra - extended display info of the creature
 * @returns {Wearer}
 */
const get_npc_wearer = (extra) => ({ race_id: extra.DisplayRaceID, sex: extra.DisplaySexID, class_id: extra.DisplayClassID });

/**
 * Get the customizations of an NPC. Some lack those which other ones need for their textures,
 * such as the style of armor of dracthyr. The first choice is used for these.
 * @param {number} extra_id - ID of the extended display info of the creature
 * @param {number} layout_id
 * @returns {Array<{ optionID: number, choiceID: number }>}
 */
const get_npc_choices = (extra_id, layout_id) => {
	const choices = [...DBCreatureDisplayExtra.get_customization_choices(extra_id)];
	const chosen_options = new Set(choices.map(({ optionID }) => optionID));

	for (const { choiceID } of choices.slice()) {
		for (const [option_id, compatible] of character_appearance.get_texture_gating(choiceID, layout_id).gates) {
			const first_choice = DBCharacterCustomization.get_choices_for_option(option_id)?.[0];
			if (chosen_options.has(option_id) || !compatible.has(first_choice?.id))
				continue;

			choices.push({ optionID: option_id, choiceID: first_choice.id });
			chosen_options.add(option_id);
		}
	}

	return choices;
};

/**
 * Get what an NPC is made of.
 * @param {{ displayID: number, always_items?: number[] }} creature
 * @returns {Promise<CharacterLook>}
 */
const get_npc_look = async (creature) => {
	const extra_id = DBCreatures.getDisplayInfo(creature.displayID).extendedDisplayInfoID;
	const extra = DBCreatureDisplayExtra.get_extra(extra_id);
	const { chr_model_id, file_data_id } = get_npc_model(extra);
	const layout_id = DBCharacterCustomization.get_texture_layout_id(chr_model_id);

	return {
		file_data_id,
		layout_id,
		wearer: get_npc_wearer(extra),
		customization_choices: get_npc_choices(extra_id, layout_id),
		equipment: build_creature_equipment(extra_id, creature),
		baked_texture: await load_baked_texture(extra)
	};
};

/**
 * Create an exporter for an NPC which is not being previewed.
 * @param {object} options
 * @param {GLContext} options.gl_context
 * @param {BufferWrapper} options.data - model of its race
 * @param {{ displayID: number, always_items?: number[] }} options.creature
 * @param {string} options.format
 * @returns {Promise<{ exporter: M2Exporter, dispose: function }>} dispose has to be called after exporting
 */
const create_npc_exporter = async ({ gl_context, data, creature, format }) => {
	return character_model.create_exporter({ gl_context, data, format, look: await get_npc_look(creature), scale: get_export_scale(creature.displayID) });
};

/**
 * Get the skins of the model of a creature which is not an NPC, and which of them is its own.
 * @param {object} creature
 * @param {number} file_data_id - Model of the creature
 * @returns {{ skins: object[], skin: object|undefined }}
 */
const get_creature_skins = (creature, file_data_id) => {
	const displays = DBCreatures.getCreatureDisplaysByFileDataID(file_data_id) ?? [];
	const skins = model_utils.get_skins(file_data_id, displays, creature.displayID);
	return { skins, skin: skins.find(skin => skin.display.ID === creature.displayID) ?? skins[0] };
};

/**
 * Get what a creature which is not an NPC looks like in the game. This is the same as in
 * the preview, unless something is changed there.
 * @param {object} creature
 * @param {BufferWrapper} data - Contents of the model, which has to be an M2
 * @param {number} file_data_id
 * @returns {Promise<{ textures: number[], geosets: Array<{ id: number, checked: boolean }> }>}
 */
const get_creature_appearance = async (creature, data, file_data_id) => {
	const { skin } = get_creature_skins(creature, file_data_id);
	const geosets = await new M2Exporter(data, [], file_data_id).getDefaultGeosets();
	data.seek(0);

	if (skin !== undefined)
		model_utils.apply_skin_geosets(geosets, skin.display);

	return { textures: skin?.display.textures ?? [], geosets };
};

/**
 * Get a function which names files after what is exported. They have the same name as in the
 * application, unless this would replace the files of something else with the same name.
 * @param {string} folder
 * @param {Iterable<{ id: number, name: string }>} entries - What can be exported to this folder, except for that with a name of its own
 * @returns {function({ id: number, name: string }): string} without extension
 */
const create_file_namer = (folder, entries) => {
	const get_base = ({ name }) => ExportHelper.sanitizeFilename(name).trim();

	const counts = new Map();
	for (const entry of entries) {
		const key = get_base(entry).toLowerCase();
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}

	return entry => {
		const base = get_base(entry);
		const is_unique = base.length > 0 && (counts.get(base.toLowerCase()) ?? 0) <= 1;
		return folder + '/' + (is_unique ? base : base + '_' + entry.id);
	};
};

const mount_and_pet_namers = new Map();

/**
 * Get where to export a mount or pet to, which is different for each of its looks.
 * @param {MountOrPet} entry - From DBMountsAndPets
 * @returns {string} without extension
 */
const get_mount_or_pet_file = (entry) => {
	if (!mount_and_pet_namers.has(entry.kind)) {
		const entries = entry.kind === 'mount' ? DBMountsAndPets.get_all_mounts() : DBMountsAndPets.get_all_pets();
		mount_and_pet_namers.set(entry.kind, create_file_namer(entry.kind + 's', entries.values()));
	}

	const file = mount_and_pet_namers.get(entry.kind)(entry);
	return entry.displayID === entry.display_ids[0] ? file : file + '_' + entry.displayID;
};

module.exports = {
	LOAD_STEPS,
	load_data,
	create_file_namer,
	get_mount_or_pet_file,
	get_creature_skins,
	get_creature_appearance,
	build_creature_equipment,
	get_export_scale,
	get_npc_model,
	get_npc_wearer,
	get_npc_choices,
	get_npc_look,
	create_npc_exporter
};
