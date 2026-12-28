/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>
	License: MIT

	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */

const log = require('../../log');
const db2 = require('../../casc/db2');
const DBModelFileData = require('./DBModelFileData');
const DBItemDisplayInfoModelMatRes = require('./DBItemDisplayInfoModelMatRes');
const DBComponentModelFileData = require('./DBComponentModelFileData');

// maps ItemID -> Map<ItemAppearanceModifierID, ItemDisplayInfoID>
const item_to_display_ids = new Map();

// maps ItemDisplayInfoID -> { modelOptions: [[fdid, ...], ...], modelIndices: [index, ...], modelTypes: [type, ...], modelTextures: [[fdid, ...], ...], geosetGroup: [...], attachmentGeosetGroup: [...] }
const display_to_data = new Map();

let is_initialized = false;
let init_promise = null;

const initialize = async () => {
	if (is_initialized)
		return;

	if (init_promise)
		return init_promise;

	init_promise = (async () => {
		log.write('Loading item models...');

		await DBModelFileData.initializeModelFileData();
		await DBComponentModelFileData.initialize();
		await DBItemDisplayInfoModelMatRes.ensureInitialized();

		// build item -> modifier -> appearance -> display chain
		const appearance_map = new Map();
		for (const row of (await db2.ItemModifiedAppearance.getAllRows()).values()) {
			if (!appearance_map.has(row.ItemID))
				appearance_map.set(row.ItemID, new Map());

			appearance_map.get(row.ItemID).set(row.ItemAppearanceModifierID, row.ItemAppearanceID);
		}

		const appearance_to_display = new Map();
		for (const [id, row] of await db2.ItemAppearance.getAllRows())
			appearance_to_display.set(id, row.ItemDisplayInfoID);

		// map item id -> modifier -> display id
		for (const [item_id, modifiers] of appearance_map) {
			for (const [modifier_id, appearance_id] of modifiers) {
				const display_id = appearance_to_display.get(appearance_id);
				if (display_id !== undefined && display_id !== 0) {
					if (!item_to_display_ids.has(item_id))
						item_to_display_ids.set(item_id, new Map());

					item_to_display_ids.get(item_id).set(modifier_id, display_id);
				}
			}
		}

		// load model and texture file data IDs from ItemDisplayInfo
		for (const [display_id, row] of await db2.ItemDisplayInfo.getAllRows()) {
			if (!row.ModelResourcesID.some(e => e > 0))
				continue;

			// store ALL file data IDs per model resource (filter by race/gender at query time)
			const model_options = [];
			const model_indices = [];
			const model_types = [];
			const model_textures = [];
			for (const [model_index, model_res_id] of row.ModelResourcesID.entries()) {
				if (model_res_id <= 0)
					continue;

				model_indices.push(model_index);
				model_types.push(row.ModelType?.[model_index]);
				model_textures.push(DBItemDisplayInfoModelMatRes.getModelTextures(display_id, model_index) ?? []);

				const file_data_ids = DBModelFileData.getModelFileDataID(model_res_id);
				if (file_data_ids && file_data_ids.length > 0)
					model_options.push(file_data_ids);
				else
					model_options.push([]);
			}

			if (model_options.every(arr => arr.length === 0))
				continue;

			// geoset groups for character model and attachment/collection models
			const geoset_group = row.GeosetGroup || [];
			const attachment_geoset_group = row.AttachmentGeosetGroup || [];

			display_to_data.set(display_id, {
				modelOptions: model_options,
				modelIndices: model_indices,
				modelTypes: model_types,
				modelTextures: model_textures,
				geosetGroup: geoset_group,
				attachmentGeosetGroup: attachment_geoset_group
			});
		}

		log.write('Loaded models for %d item displays', display_to_data.size);
		is_initialized = true;
		init_promise = null;
	})();

	return init_promise;
};

const ensure_initialized = async () => {
	if (!is_initialized)
		await initialize();
};

/**
 * Resolve display ID for an item, optionally with a specific modifier.
 * @param {number} item_id
 * @param {number} [modifier_id]
 * @returns {number|undefined}
 */
const resolve_display_id = (item_id, modifier_id) => {
	const modifiers = item_to_display_ids.get(item_id);
	if (!modifiers)
		return undefined;

	if (modifier_id !== undefined)
		return modifiers.get(modifier_id);

	// default: prefer modifier 0, else lowest available
	if (modifiers.has(0))
		return modifiers.get(0);

	const sorted = [...modifiers.keys()].sort((a, b) => a - b);
	return modifiers.get(sorted[0]);
};

/**
 * Get model file data IDs for an item (first option per model resource).
 * @param {number} item_id
 * @param {number} [modifier_id]
 * @returns {Array<number>|null}
 */
const get_item_models = (item_id, modifier_id) => {
	const display_id = resolve_display_id(item_id, modifier_id);
	if (display_id === undefined)
		return null;

	const data = display_to_data.get(display_id);
	if (!data?.modelOptions)
		return null;

	// return first option for each model resource
	const models = data.modelOptions.map(opts => opts[0]).filter(Boolean);
	return models.length > 0 ? models : null;
};

// which of the two models of shoulders is which
const SHOULDER_POSITIONS = ['left', 'right'];

/**
 * Models of an item which fit a character.
 * @typedef {object} DisplayModels
 * @property {number} ID
 * @property {number[]} models
 * @property {number[]} modelIndices - Which of the two models of the item each of them is, as one of
 * them can be missing. This decides on where it is worn, see get_attachment_id() in EquipmentSlots
 * @property {Array<number|undefined>} modelTypes - ModelType of each of them, see there as well
 * @property {Array<Array<number|undefined>>} modelTextures
 * @property {number[]} geosetGroup
 * @property {number[]} attachmentGeosetGroup
 */

/**
 * Get the models of an item which fit a character, with the textures of each.
 * @param {number} display_id
 * @param {object} data - entry of display_to_data
 * @param {number} [race_id]
 * @param {number} [gender_index]
 * @param {'left'|'right'} [shoulder_position] - for shoulder items, return only the specified side
 * @returns {DisplayModels}
 */
const select_display_models = (display_id, data, race_id, gender_index, shoulder_position) => {
	const models = [];
	const model_indices = [];
	const model_types = [];
	const model_textures = [];

	const has_character = race_id !== undefined && gender_index !== undefined;

	const find_model = (options, position) => {
		if (!has_character)
			return options[0];

		// both shoulders can have the same options, which are then for either side
		const for_position = DBComponentModelFileData.getModelsForRaceGenderByPosition(options, race_id, gender_index)[position];
		return for_position ?? DBComponentModelFileData.getModelForRaceGender(options, race_id, gender_index);
	};

	for (const [index, options] of data.modelOptions.entries()) {
		const model_index = data.modelIndices[index];
		const position = SHOULDER_POSITIONS[model_index];

		// some items are only for one shoulder
		if (shoulder_position !== undefined && position !== shoulder_position)
			continue;

		const file_data_id = find_model(options, position);
		if (!file_data_id)
			continue;

		models.push(file_data_id);
		model_indices.push(model_index);
		model_types.push(data.modelTypes[index]);
		model_textures.push(data.modelTextures[index]);
	}

	return {
		ID: display_id,
		models,
		modelIndices: model_indices,
		modelTypes: model_types,
		modelTextures: model_textures,
		geosetGroup: data.geosetGroup,
		attachmentGeosetGroup: data.attachmentGeosetGroup
	};
};

/**
 * Get display data for an item (models and textures).
 * Filters models by race/gender if provided.
 * @param {number} item_id
 * @param {number} [race_id] - character race ID for filtering
 * @param {number} [gender_index] - 0=male, 1=female for filtering
 * @param {number} [modifier_id] - item appearance modifier (skin index)
 * @param {'left'|'right'} [shoulder_position] - for shoulder items, return only the specified side
 * @returns {DisplayModels|null}
 */
const get_item_display = (item_id, race_id, gender_index, modifier_id, shoulder_position) => {
	const display_id = resolve_display_id(item_id, modifier_id);
	if (display_id === undefined)
		return null;

	const data = display_to_data.get(display_id);
	if (!data)
		return null;

	return select_display_models(display_id, data, race_id, gender_index, shoulder_position);
};

/**
 * Get ItemDisplayInfoID for an item.
 * @param {number} item_id
 * @param {number} [modifier_id]
 * @returns {number|undefined}
 */
const get_display_id = (item_id, modifier_id) => {
	return resolve_display_id(item_id, modifier_id);
};

/**
 * Get available modifier IDs for an item.
 * @param {number} item_id
 * @returns {number[]}
 */
const get_item_modifiers = (item_id) => {
	const modifiers = item_to_display_ids.get(item_id);
	if (!modifiers)
		return [];

	return [...modifiers.keys()].sort((a, b) => a - b);
};

/**
 * Get display data directly by ItemDisplayInfoID (skips item->display lookup).
 * @param {number} display_id
 * @param {number} [race_id]
 * @param {number} [gender_index]
 * @param {'left'|'right'} [shoulder_position] - for shoulder items, return only the specified side
 * @returns {DisplayModels|null}
 */
const get_display_data = (display_id, race_id, gender_index, shoulder_position) => {
	const data = display_to_data.get(display_id);
	if (!data)
		return null;

	return select_display_models(display_id, data, race_id, gender_index, shoulder_position);
};

module.exports = {
	initialize,
	ensureInitialized: ensure_initialized,
	getItemModels: get_item_models,
	getItemDisplay: get_item_display,
	getDisplayId: get_display_id,
	getDisplayData: get_display_data,
	getItemModifiers: get_item_modifiers
};
