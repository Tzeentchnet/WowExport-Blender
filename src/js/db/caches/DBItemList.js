/*!
	Part of wow.export (https://github.com/Kruithne/wow.export), License: MIT
	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */
const log = require('../../log');
const core = require('../../core');
const db2 = require('../../casc/db2');
const DBItems = require('./DBItems');
const DBModelFileData = require('./DBModelFileData');
const DBTextureFileData = require('./DBTextureFileData');
const MultiMap = require('../../MultiMap');
const listfile = require('../../casc/listfile');

const ITEM_SLOTS_IGNORED = [0, 18, 11, 12, 24, 25, 27, 28];

class Item {
	constructor(item, item_appearance_row, textures, models) {
		this.id = item.id;
		this.name = item.name;
		this.isUnknown = item.isUnknown;

		this.inventoryType = item.inventoryType;
		this.quality = item.quality;

		this.icon = item_appearance_row?.DefaultIconFileDataID ?? 0;

		if (this.icon == 0)
			this.icon = item.iconFileDataID;

		this.models = models;
		this.textures = textures;

		this.modelCount = this.models?.length ?? 0;
		this.textureCount = this.textures?.length ?? 0;
	}

	get itemSlotName() {
		const ItemSlot = require('../../wow/ItemSlot');
		return ItemSlot.getSlotName(this.inventoryType);
	}

	get displayName() {
		return this.name + ' (' + this.id + ')';
	}
}

let items = [];
let is_initialized = false;
let init_promise = null;
let unknown_promise = null;

/**
 * Add items from the item cache to the list.
 * @param {boolean} is_unknown If true, only add items without a name. Otherwise, only add those with a name.
 */
const add_items = async (is_unknown) => {
	const appearance_map = new Map();
	for (const row of (await db2.ItemModifiedAppearance.getAllRows()).values())
		appearance_map.set(row.ItemID, row.ItemAppearanceID);

	const material_map = new MultiMap();
	for (const row of (await db2.ItemDisplayInfoMaterialRes.getAllRows()).values())
		material_map.set(row.ItemDisplayInfoID, row.MaterialResourcesID);

	for (const item of DBItems.getAllItems()) {
		if (item.isUnknown !== is_unknown || ITEM_SLOTS_IGNORED.includes(item.inventoryType))
			continue;

		const item_appearance_row = await db2.ItemAppearance.getRow(appearance_map.get(item.id));

		let materials = null;
		let models = null;
		if (item_appearance_row !== null) {
			materials = [];
			models = [];

			const item_display_info_row = await db2.ItemDisplayInfo.getRow(item_appearance_row.ItemDisplayInfoID);
			if (item_display_info_row !== null) {
				materials.push(...item_display_info_row.ModelMaterialResourcesID);
				models.push(...item_display_info_row.ModelResourcesID);
			}

			const material_res = material_map.get(item_appearance_row.ItemDisplayInfoID);
			if (material_res !== undefined)
				Array.isArray(material_res) ? materials.push(...material_res) : materials.push(material_res);

			materials = materials.filter(e => e !== 0);
			models = models.filter(e => e !== 0);
		}

		items.push(Object.freeze(new Item(item, item_appearance_row, materials, models)));
	}

	log.write('DBItemList: loaded %d items', items.length);
};

const initialize_items = async (progress_fn) => {
	if (is_initialized)
		return;

	if (init_promise)
		return init_promise;

	init_promise = (async () => {
		if (progress_fn)
			await progress_fn('Loading model file data...');

		await DBModelFileData.initializeModelFileData();

		if (progress_fn)
			await progress_fn('Loading item data...');

		await DBItems.ensureInitialized();
		await add_items(false);

		is_initialized = true;
		init_promise = null;
	})();

	return init_promise;
};

const initialize = async (progress_fn) => {
	await initialize_items(progress_fn);

	// this can be enabled after the list was loaded.
	if (core.view.config.itemViewerShowAll)
		await (unknown_promise ??= add_items(true));
};

const ensure_initialized = async () => {
	if (!is_initialized)
		await initialize();
};

const get_items = () => items;

const get_item_models = (item) => {
	if (!item.models)
		return [];

	const list = new Set();
	for (const model_id of item.models) {
		const file_data_ids = DBModelFileData.getModelFileDataID(model_id);
		for (const file_data_id of file_data_ids) {
			const entry = listfile.getByID(file_data_id);
			if (entry !== undefined)
				list.add(`${entry} [${file_data_id}]`);
		}
	}

	return [...list];
};

const get_item_textures = async (item) => {
	if (!item.textures)
		return [];

	await DBTextureFileData.ensureInitialized();

	const list = new Set();
	for (const texture_id of item.textures) {
		const file_data_ids = DBTextureFileData.getTextureFDIDsByMatID(texture_id);
		if (file_data_ids) {
			for (const file_data_id of file_data_ids) {
				const entry = listfile.getByID(file_data_id);
				if (entry !== undefined)
					list.add(`${entry} [${file_data_id}]`);
			}
		}
	}

	return [...list];
};

module.exports = {
	Item,
	ITEM_SLOTS_IGNORED,
	initialize,
	ensureInitialized: ensure_initialized,
	getItems: get_items,
	getItemModels: get_item_models,
	getItemTextures: get_item_textures
};
