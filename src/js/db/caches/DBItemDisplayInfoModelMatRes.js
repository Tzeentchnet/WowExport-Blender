/*!
	wow.export (https://github.com/Kruithne/wow.export)
	License: MIT

	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */
const log = require('../../log');
const db2 = require('../../casc/db2');
const DBTextureFileData = require('./DBTextureFileData');

const itemDisplays = new Map();

// maps ItemDisplayInfoID -> texture of the cloak which is part of the character model
const cloak_textures = new Map();

// replaceable texture type that cloak geosets of character models use
const CLOAK_TEXTURE_TYPE = 2;

let is_initialized = false;

/**
 * Initialize Item Display Info Model Mat Res DB2.
 */
const initializeIDIMMR = async () => {
	if (is_initialized)
		return;

	await DBTextureFileData.ensureInitialized();

	log.write('Loading item display info model mat res...');

	for (const [id, row] of await db2.ItemDisplayInfoModelMatRes.getAllRows()) {
		if (id === 0)
			continue;
		const itemdisplayinfoid = row.ItemDisplayInfoID;
		const matresid = row.MaterialResourcesID;
		const textureFileDataIDs = DBTextureFileData.getTextureFDIDsByMatID(matresid);

		if (textureFileDataIDs !== undefined) {
			if (itemDisplays.has(itemdisplayinfoid))
				itemDisplays.get(itemdisplayinfoid).push(...textureFileDataIDs);
			else
				itemDisplays.set(itemdisplayinfoid, [...textureFileDataIDs]);

			// other model indices are for models which are attached to the character.
			if (row.TextureType === CLOAK_TEXTURE_TYPE && !row.ModelIndex)
				cloak_textures.set(itemdisplayinfoid, textureFileDataIDs[0]);
		}
	}

	log.write('Loaded %d item display info model mat res items', itemDisplays.size);
	is_initialized = true;
};

const ensure_initialized = async () => {
	if (!is_initialized)
		await initializeIDIMMR();
};

/**
 * Get texturefile id's by ItemDisplayInfoId
 * @param {number} ItemDisplayInfoId
 * @returns {number[]|undefined}
 */
const getItemDisplayIdTextureFileIds = (ItemDisplayInfoId) => {
	return itemDisplays.get(ItemDisplayInfoId);
};

/**
 * Get the texture for the cloak geoset of a character model. Cloaks do not have
 * a model of their own, so they are not covered by DBItemModels.
 * @param {number} display_id
 * @returns {number|undefined}
 */
const get_cloak_texture = (display_id) => {
	return cloak_textures.get(display_id);
};

module.exports = {
	CLOAK_TEXTURE_TYPE,
	initialize: initializeIDIMMR,
	ensureInitialized: ensure_initialized,
	getItemDisplayIdTextureFileIds,
	getCloakTexture: get_cloak_texture,
};
