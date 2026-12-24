/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// texture types of a model which are replaced by the textures of a display, in
// the order in which the display has them. A model is either for creatures or items.
const CREATURE_TEXTURE_TYPES = [11, 12, 13];
const ITEM_TEXTURE_TYPES = [2, 3, 4, 24];

/**
 * Get the index of the texture that a display has for a texture type.
 * @param {number} texture_type
 * @returns {number} -1 if displays do not replace this type
 */
const get_display_texture_index = (texture_type) => {
	return Math.max(CREATURE_TEXTURE_TYPES.indexOf(texture_type), ITEM_TEXTURE_TYPES.indexOf(texture_type));
};

module.exports = {
	ITEM_TEXTURE_TYPES,
	get_display_texture_index
};
