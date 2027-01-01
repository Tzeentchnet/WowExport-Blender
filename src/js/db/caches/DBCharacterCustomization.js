/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>
	License: MIT

	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */
const log = require('../../log');
const db2 = require('../../casc/db2');
const DBCreatures = require('./DBCreatures');
const { EQUIPMENT_SLOTS } = require('../../wow/EquipmentSlots');

const tfd_map = new Map();
const choice_to_geoset = new Map();
const choice_to_chr_cust_material_id = new Map();
const choice_to_skinned_model = new Map();
const choice_to_bone_sets = new Map();
const unsupported_choices = new Array();

const options_by_chr_model = new Map();
const option_to_choices = new Map();
const choice_to_option = new Map();
const default_options = new Array();

const chr_model_id_to_file_data_id = new Map();
const chr_model_id_to_texture_layout_id = new Map();

const chr_race_map = new Map();
const chr_race_x_chr_model_map = new Map();

const chr_model_material_map = new Map();
const char_component_texture_section_map = new Map();
const chr_model_texture_layer_map = new Map();
const layout_to_default_materials = new Map();

const HAIR_TEXTURE_TYPE = 6;

const geoset_map = new Map();
const chr_cust_mat_map = new Map();
const chr_cust_skinned_model_map = new Map();
const bone_set_map = new Map();
const cond_model_map = new Map();
const choice_to_cond_file_data_id = new Map();

let is_initialized = false;
let init_promise = null;

const ensureInitialized = async () => {
	if (is_initialized)
		return;

	if (init_promise)
		return init_promise;

	init_promise = _initialize();
	await init_promise;
};

const _initialize = async () => {
	log.write('Loading character customization data...');

	// texture file data mapping
	for (const tfd_row of (await db2.TextureFileData.getAllRows()).values()) {
		if (tfd_row.UsageType != 0)
			continue;
		tfd_map.set(tfd_row.MaterialResourcesID, tfd_row.FileDataID);
	}

	// creature data (needed for ChrModel -> FileDataID)
	await DBCreatures.initializeCreatureData();

	// conditional model mapping (ChrCustomizationCondModel -> CreatureModelData -> FileDataID)
	for (const [cond_model_id, cond_model_row] of await db2.ChrCustomizationCondModel.getAllRows())
		cond_model_map.set(cond_model_id, cond_model_row.CreatureModelDataID);

	// customization elements
	for (const chr_customization_element_row of (await db2.ChrCustomizationElement.getAllRows()).values()) {
		if (chr_customization_element_row.ChrCustomizationGeosetID != 0) {
			// a choice may control multiple geosets, some of which only apply in
			// combination with another choice (e.g. vines that match a hair style)
			const geoset = {
				geoset_id: chr_customization_element_row.ChrCustomizationGeosetID,
				related_choice_id: chr_customization_element_row.RelatedChrCustomizationChoiceID
			};

			if (choice_to_geoset.has(chr_customization_element_row.ChrCustomizationChoiceID))
				choice_to_geoset.get(chr_customization_element_row.ChrCustomizationChoiceID).push(geoset);
			else
				choice_to_geoset.set(chr_customization_element_row.ChrCustomizationChoiceID, [geoset]);
		}

		if (chr_customization_element_row.ChrCustomizationSkinnedModelID != 0) {
			// a single choice may carry multiple skinned-model elements (e.g.
			// mechagnome legs reference two geoset groups), so accumulate them. some
			// only apply in combination with another choice, such as jewelry of
			// dracthyr, which has a different one for each of their horns
			const skinned_model = {
				id: chr_customization_element_row.ChrCustomizationSkinnedModelID,
				related_choice_id: chr_customization_element_row.RelatedChrCustomizationChoiceID
			};

			if (choice_to_skinned_model.has(chr_customization_element_row.ChrCustomizationChoiceID))
				choice_to_skinned_model.get(chr_customization_element_row.ChrCustomizationChoiceID).push(skinned_model);
			else
				choice_to_skinned_model.set(chr_customization_element_row.ChrCustomizationChoiceID, [skinned_model]);

			unsupported_choices.push(chr_customization_element_row.ChrCustomizationChoiceID);
		}

		if (chr_customization_element_row.ChrCustomizationBoneSetID != 0) {
			// faces of orcs have one for each of their models, which are hunched and upright
			const choice_id = chr_customization_element_row.ChrCustomizationChoiceID;
			if (!choice_to_bone_sets.has(choice_id))
				choice_to_bone_sets.set(choice_id, []);

			choice_to_bone_sets.get(choice_id).push(chr_customization_element_row.ChrCustomizationBoneSetID);
		}

		if (chr_customization_element_row.ChrCustomizationCondModelID != 0) {
			const creature_model_data_id = cond_model_map.get(chr_customization_element_row.ChrCustomizationCondModelID);
			if (creature_model_data_id !== undefined) {
				const file_data_id = DBCreatures.getFileDataIDByModelDataID(creature_model_data_id);
				if (file_data_id !== undefined)
					choice_to_cond_file_data_id.set(chr_customization_element_row.ChrCustomizationChoiceID, file_data_id);
				else
					log.write('ChrCustomizationCondModel %d references unknown CreatureModelData %d', chr_customization_element_row.ChrCustomizationCondModelID, creature_model_data_id);
			}
		}

		if (chr_customization_element_row.ChrCustomizationDisplayInfoID != 0)
			unsupported_choices.push(chr_customization_element_row.ChrCustomizationChoiceID);

		if (chr_customization_element_row.ChrCustomizationMaterialID != 0) {
			if (choice_to_chr_cust_material_id.has(chr_customization_element_row.ChrCustomizationChoiceID))
				choice_to_chr_cust_material_id.get(chr_customization_element_row.ChrCustomizationChoiceID).push({ ChrCustomizationMaterialID: chr_customization_element_row.ChrCustomizationMaterialID, RelatedChrCustomizationChoiceID: chr_customization_element_row.RelatedChrCustomizationChoiceID });
			else
				choice_to_chr_cust_material_id.set(chr_customization_element_row.ChrCustomizationChoiceID, [{ ChrCustomizationMaterialID: chr_customization_element_row.ChrCustomizationMaterialID, RelatedChrCustomizationChoiceID: chr_customization_element_row.RelatedChrCustomizationChoiceID }]);

			const mat_row = await db2.ChrCustomizationMaterial.getRow(chr_customization_element_row.ChrCustomizationMaterialID);
			if (mat_row !== null)
				chr_cust_mat_map.set(mat_row.ID, { ChrModelTextureTargetID: mat_row.ChrModelTextureTargetID, FileDataID: tfd_map.get(mat_row.MaterialResourcesID) });
		}
	}

	// customization options + choices
	const options_by_model = new Map();
	const choices_by_option = new Map();

	for (const [chr_customization_option_id, chr_customization_option_row] of await db2.ChrCustomizationOption.getAllRows()) {
		const model_id = chr_customization_option_row.ChrModelID;
		if (!options_by_model.has(model_id))
			options_by_model.set(model_id, []);

		options_by_model.get(model_id).push([chr_customization_option_id, chr_customization_option_row]);
	}

	for (const [chr_customization_choice_id, chr_customization_choice_row] of await db2.ChrCustomizationChoice.getAllRows()) {
		const option_id = chr_customization_choice_row.ChrCustomizationOptionID;
		if (!choices_by_option.has(option_id))
			choices_by_option.set(option_id, []);

		choices_by_option.get(option_id).push([chr_customization_choice_id, chr_customization_choice_row]);
		choice_to_option.set(chr_customization_choice_id, option_id);
	}

	// ChrModel -> FileDataID, texture layout, options, choices
	for (const [chr_model_id, chr_model_row] of await db2.ChrModel.getAllRows()) {
		const file_data_id = DBCreatures.getFileDataIDByDisplayID(chr_model_row.DisplayID);

		chr_model_id_to_file_data_id.set(chr_model_id, file_data_id);
		chr_model_id_to_texture_layout_id.set(chr_model_id, chr_model_row.CharComponentTextureLayoutID);

		const model_options = options_by_model.get(chr_model_id);
		if (!model_options)
			continue;

		for (const [chr_customization_option_id, chr_customization_option_row] of model_options) {
			const choice_list = [];

			if (!options_by_chr_model.has(chr_customization_option_row.ChrModelID))
				options_by_chr_model.set(chr_customization_option_row.ChrModelID, []);

			let option_name = '';
			if (chr_customization_option_row.Name_lang != '')
				option_name = chr_customization_option_row.Name_lang;
			else
				option_name = 'Option ' + chr_customization_option_row.OrderIndex;

			options_by_chr_model.get(chr_customization_option_row.ChrModelID).push({ id: chr_customization_option_id, label: option_name });

			const option_choices = choices_by_option.get(chr_customization_option_id);
			if (option_choices) {
				for (const [chr_customization_choice_id, chr_customization_choice_row] of option_choices) {
					let name = '';
					if (chr_customization_choice_row.Name_lang != '')
						name = chr_customization_choice_row.Name_lang;
					else
						name = 'Choice ' + chr_customization_choice_row.OrderIndex;

					const [swatch_color_0, swatch_color_1] = chr_customization_choice_row.SwatchColor || [0, 0];
					choice_list.push({
						id: chr_customization_choice_id,
						label: name,
						swatch_color_0,
						swatch_color_1
					});
				}
			}

			const is_color_swatch = choice_list.some(c => c.swatch_color_0 !== 0 || c.swatch_color_1 !== 0);
			option_to_choices.set(chr_customization_option_id, choice_list);
			if (is_color_swatch)
				options_by_chr_model.get(chr_customization_option_row.ChrModelID)[options_by_chr_model.get(chr_customization_option_row.ChrModelID).length - 1].is_color_swatch = true;

			if (!(chr_customization_option_row.Flags & 0x20))
				default_options.push(chr_customization_option_id);
		}
	}

	// races
	for (const [chr_race_id, chr_race_row] of await db2.ChrRaces.getAllRows()) {
		const flags = chr_race_row.Flags;
		chr_race_map.set(chr_race_id, {
			id: chr_race_id,
			name: chr_race_row.Name_lang,
			isNPCRace: ((flags & 1) == 1 && chr_race_id != 23 && chr_race_id != 75),
			playable_bit: chr_race_row.PlayableRaceBit ?? -1,
			hidden_slots: EQUIPMENT_SLOTS.map(slot => slot.id).filter(slot_id => (chr_race_row.TransmogrifyDisabledSlotMask ?? 0) & (1 << (slot_id - 1)))
		});
	}

	// race -> model mapping
	for (const chr_race_x_chr_model_row of (await db2.ChrRaceXChrModel.getAllRows()).values()) {
		if (!chr_race_x_chr_model_map.has(chr_race_x_chr_model_row.ChrRacesID))
			chr_race_x_chr_model_map.set(chr_race_x_chr_model_row.ChrRacesID, new Map());

		chr_race_x_chr_model_map.get(chr_race_x_chr_model_row.ChrRacesID).set(chr_race_x_chr_model_row.Sex, chr_race_x_chr_model_row.ChrModelID);
	}

	// model materials
	for (const chr_model_material_row of (await db2.ChrModelMaterial.getAllRows()).values())
		chr_model_material_map.set(chr_model_material_row.CharComponentTextureLayoutsID + '-' + chr_model_material_row.TextureType, chr_model_material_row);

	// component texture sections
	for (const char_component_texture_section_row of (await db2.CharComponentTextureSections.getAllRows()).values()) {
		if (!char_component_texture_section_map.has(char_component_texture_section_row.CharComponentTextureLayoutID))
			char_component_texture_section_map.set(char_component_texture_section_row.CharComponentTextureLayoutID, []);

		char_component_texture_section_map.get(char_component_texture_section_row.CharComponentTextureLayoutID).push(char_component_texture_section_row);
	}

	// model texture layers
	for (const chr_model_texture_layer_row of (await db2.ChrModelTextureLayer.getAllRows()).values())
		chr_model_texture_layer_map.set(chr_model_texture_layer_row.CharComponentTextureLayoutsID + '-' + chr_model_texture_layer_row.ChrModelTextureTargetID[0], chr_model_texture_layer_row);

	find_default_materials(await db2.ChrModel.getAllRows());

	// customization geosets
	for (const [chr_customization_geoset_id, chr_customization_geoset_row] of await db2.ChrCustomizationGeoset.getAllRows()) {
		const geoset = chr_customization_geoset_row.GeosetType.toString().padStart(2, '0') + chr_customization_geoset_row.GeosetID.toString().padStart(2, '0');
		geoset_map.set(chr_customization_geoset_id, Number(geoset));
	}

	// customization skinned models
	for (const [chr_customization_skinned_model_id, chr_customization_skinned_model_row] of await db2.ChrCustomizationSkinnedModel.getAllRows())
		chr_cust_skinned_model_map.set(chr_customization_skinned_model_id, chr_customization_skinned_model_row);

	// shapes of faces
	if (choice_to_bone_sets.size > 0) {
		for (const [bone_set_id, bone_set_row] of await db2.ChrCustomizationBoneSet.getAllRows())
			bone_set_map.set(bone_set_id, bone_set_row);
	}

	log.write('Character customization data loaded');
	is_initialized = true;
	init_promise = null;
};

/**
 * Find textures of models which none of their options has anything for, such as the eyes of Gilneans.
 * They get those which another race with the same model has at first.
 * @param {Map<number, object>} models
 */
const find_default_materials = (models) => {
	const get_texture_type = (layout_id, material) => {
		const target = chr_cust_mat_map.get(material.ChrCustomizationMaterialID)?.ChrModelTextureTargetID;
		return chr_model_texture_layer_map.get(layout_id + '-' + target)?.TextureType;
	};

	const get_materials = (model_id, choice_count) => (options_by_chr_model.get(model_id) ?? [])
		.flatMap(option => option_to_choices.get(option.id).slice(0, choice_count))
		.flatMap(choice => choice_to_chr_cust_material_id.get(choice.id) ?? []);

	for (const [model_id, { DisplayID, CharComponentTextureLayoutID: layout_id }] of models) {
		const other_ids = [...models.keys()].filter(id => id !== model_id && models.get(id).DisplayID === DisplayID);
		if (!options_by_chr_model.has(model_id) || other_ids.length === 0)
			continue;

		const own_types = new Set(get_materials(model_id).map(material => get_texture_type(layout_id, material)));
		const missing = other_ids.flatMap(id => get_materials(id, 1)).filter(material => {
			const type = get_texture_type(layout_id, material);
			return type !== undefined && !own_types.has(type);
		});

		if (missing.length > 0)
			layout_to_default_materials.set(layout_id, missing);
	}
};

// getters
const get_model_file_data_id = (model_id) => chr_model_id_to_file_data_id.get(model_id);
const get_texture_layout_id = (model_id) => chr_model_id_to_texture_layout_id.get(model_id);
const get_options_for_model = (model_id) => options_by_chr_model.get(model_id);
const get_choices_for_option = (option_id) => option_to_choices.get(option_id);
const get_choice_option = (choice_id) => choice_to_option.get(choice_id);
const get_default_options = () => default_options;
const get_option_to_choices_map = () => option_to_choices;

const get_chr_model_id = (race_id, sex) => {
	const models = chr_race_x_chr_model_map.get(race_id);
	if (!models)
		return undefined;

	return models.get(sex);
};

const get_race_models = (race_id) => chr_race_x_chr_model_map.get(race_id);
const get_chr_race_map = () => chr_race_map;

/**
 * Get all races that have a model, without those that have the same models as another one, such
 * as races which are part of both factions.
 * @returns {Array<{ id: number, name: string, isNPCRace: boolean, playable_bit: number, hidden_slots: number[] }>}
 * hidden_slots are where the game never shows armor, such as on the limbs of mechagnomes
 */
const get_distinct_races = () => {
	const listed_models = new Set();
	const races = [];

	for (const [race_id, race] of chr_race_map) {
		const models = [...chr_race_x_chr_model_map.get(race_id)?.values() ?? []];
		if (models.some(model_id => !listed_models.has(model_id)))
			races.push(race);

		for (const model_id of models)
			listed_models.add(model_id);
	}

	return races;
};

/**
 * Get the geosets that a choice controls.
 * @param {number} choice_id
 * @param {Set<number>} [active_choice_ids] - only include geosets which apply with these choices
 * @returns {number[]}
 */
const get_choice_geosets = (choice_id, active_choice_ids) => {
	const geosets = [];
	for (const { geoset_id, related_choice_id } of choice_to_geoset.get(choice_id) ?? []) {
		if (active_choice_ids && related_choice_id && !active_choice_ids.has(related_choice_id))
			continue;

		const geoset = geoset_map.get(geoset_id);
		if (geoset !== undefined)
			geosets.push(geoset);
	}

	return geosets;
};

const get_choice_materials = (choice_id) => choice_to_chr_cust_material_id.get(choice_id);

const get_chr_cust_material = (mat_id) => chr_cust_mat_map.get(mat_id);

const get_model_texture_layer = (layout_id, target_id) => chr_model_texture_layer_map.get(layout_id + '-' + target_id);

/**
 * Get the textures of a character, in the order to apply them.
 * @param {number} layout_id
 * @param {Array<{ optionID: number, choiceID: number }>} active_choices
 * @returns {Array<{ material: object, layer: object }>}
 */
const get_active_materials = (layout_id, active_choices) => {
	const choice_ids = new Set(active_choices.map(({ choiceID }) => choiceID));

	const find_materials = (rows) => (rows ?? [])
		.filter(row => row.RelatedChrCustomizationChoiceID === 0 || choice_ids.has(row.RelatedChrCustomizationChoiceID))
		.map(row => {
			const material = get_chr_cust_material(row.ChrCustomizationMaterialID);
			return { material, layer: get_model_texture_layer(layout_id, material?.ChrModelTextureTargetID) };
		})
		.filter(({ layer }) => layer !== undefined);

	const materials = active_choices.flatMap(({ choiceID }) => find_materials(get_choice_materials(choiceID)));
	materials.push(...find_materials(layout_to_default_materials.get(layout_id)));

	// some hair styles have no texture for any color, such as four of male Gilneans. Others have
	// one for the same color, and beards need it even if there is no hair.
	if (!materials.some(({ layer }) => layer.TextureType === HAIR_TEXTURE_TYPE)) {
		const other_choices = active_choices.flatMap(({ optionID }) => option_to_choices.get(optionID) ?? []);
		const hair = other_choices
			.flatMap(({ id }) => find_materials(get_choice_materials(id)?.filter(row => row.RelatedChrCustomizationChoiceID !== 0)))
			.find(({ layer }) => layer.TextureType === HAIR_TEXTURE_TYPE);

		if (hair !== undefined)
			materials.push(hair);
	}

	return materials;
};

const get_model_material = (layout_id, texture_type) => chr_model_material_map.get(layout_id + '-' + texture_type);
const get_texture_sections = (layout_id) => char_component_texture_section_map.get(layout_id);

const get_model_material_map = () => chr_model_material_map;
const get_model_texture_layer_map = () => chr_model_texture_layer_map;

const get_texture_file_data_id = (material_resources_id) => tfd_map.get(material_resources_id);

// resolve a choice to its external collection model(s) + geoset(s)
// (submeshID = type*100+id); a choice may map to multiple skinned models.
// pass the ids of all active choices to leave out those which need another one
const get_skinned_model_for_choice = (choice_id, active_choice_ids) => {
	const skinned_models = choice_to_skinned_model.get(choice_id);
	if (skinned_models === undefined)
		return undefined;

	const result = [];
	for (const { id, related_choice_id } of skinned_models) {
		if (active_choice_ids && related_choice_id && !active_choice_ids.has(related_choice_id))
			continue;

		const row = chr_cust_skinned_model_map.get(id);
		if (row === undefined)
			continue;

		result.push({ FileDataID: row.CollectionsFileDataID, geoset: (row.GeosetType * 100) + row.GeosetID, geoset_group: row.GeosetType });
	}

	return result.length > 0 ? result : undefined;
};
const get_choice_cond_model_file_data_id = (choice_id) => choice_to_cond_file_data_id.get(choice_id);

/**
 * Get the .bone file with the shape of a face.
 * @param {number} choice_id
 * @param {number} model_file_data_id - Model of the character, as each has its own bones
 * @returns {number|undefined}
 */
const get_choice_bone_file_data_id = (choice_id, model_file_data_id) => {
	return choice_to_bone_sets.get(choice_id)
		?.map(bone_set_id => bone_set_map.get(bone_set_id))
		.find(bone_set => bone_set?.ModelFileDataID === model_file_data_id)?.BoneFileDataID;
};

module.exports = {
	ensureInitialized,

	get_model_file_data_id,
	get_texture_layout_id,
	get_options_for_model,
	get_choices_for_option,
	get_choice_option,
	get_default_options,
	get_option_to_choices_map,

	get_chr_model_id,
	get_race_models,
	get_chr_race_map,
	get_distinct_races,

	get_choice_geosets,
	get_choice_materials,
	get_active_materials,
	get_chr_cust_material,

	get_model_texture_layer,
	get_model_material,
	get_texture_sections,
	get_model_material_map,
	get_model_texture_layer_map,

	get_texture_file_data_id,
	get_skinned_model_for_choice,
	get_choice_cond_model_file_data_id,
	get_choice_bone_file_data_id
};
