/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// WMO groups have up to two sets of vertex colors. The first is light which is baked into the
// building, the second is for the shaders of materials. A group can have just the second one.

const GROUP_FLAG_LIGHT = 0x4;
const GROUP_FLAG_BLEND = 0x1000000;
const GROUP_FLAG_EXTERIOR = 0x8;
const GROUP_FLAG_EXTERIOR_LIT = 0x40;

const WMO_FLAG_SKIP_BASE_COLOR = 0x2;
const WMO_FLAG_LIGHTEN_INTERIORS = 0x8;

const COLOR_UNSET = 0xFFFFFF;

// Light which is darker than this can not be seen, and is not worth including.
const MIN_VISIBLE_LIGHT = 8;

/**
 * Get the vertex colors which are light, as they are stored in the file.
 * @param {WMOLoader} group
 * @returns {Array<number>|undefined} BGRA for each vertex.
 */
const get_light_colors = group => (group.flags & GROUP_FLAG_LIGHT) !== 0 ? group.vertexColours?.[0] : undefined;

/**
 * Get the vertex colors which the shaders of materials use, for example to fade glows.
 * @param {WMOLoader} group
 * @returns {Array<number>|undefined} BGRA for each vertex.
 */
const get_blend_colors = (group) => {
	if ((group.flags & GROUP_FLAG_BLEND) === 0)
		return undefined;

	return group.vertexColours?.[(group.flags & GROUP_FLAG_LIGHT) !== 0 ? 1 : 0];
};

/**
 * Get the color of light which is everywhere inside of a group.
 * @param {WMOLoader} wmo
 * @param {WMOLoader} group
 * @returns {number[]} BGR, from 0 to 255.
 */
const get_ambient_color = (wmo, group) => {
	const own = group.ambientColor;
	const colors = own !== undefined && (own & 0xFFFFFF) !== COLOR_UNSET ? [own] : wmo.globalAmbientColors ?? [wmo.ambientColor ?? 0];
	return [0, 8, 16].map(shift => colors.reduce((sum, color) => sum + (color >> shift & 0xFF), 0) / colors.length);
};

/**
 * Get the light which is baked into a WMO group. This is in addition to that of the sun and sky,
 * which only reaches the outside of buildings.
 * @param {WMOLoader} wmo
 * @param {WMOLoader} group
 * @returns {Float32Array|null} RGB for each vertex or null without any, where 1 is a texture at its
 * own brightness and 2 the maximum. Like textures, these are not linear.
 */
const get_baked_light = (wmo, group) => {
	const colors = get_light_colors(group);
	const is_exterior = (group.flags & (GROUP_FLAG_EXTERIOR | GROUP_FLAG_EXTERIOR_LIT)) !== 0;
	if (colors === undefined && is_exterior)
		return null;

	const ambient = get_ambient_color(wmo, group);
	const is_lightened = (wmo.flags & WMO_FLAG_LIGHTEN_INTERIORS) !== 0;

	// Colors of older buildings already include the ambient light.
	const base = (wmo.flags & WMO_FLAG_SKIP_BASE_COLOR) !== 0 ? 0 : wmo.ambientColor ?? 0;

	// The first batches are between the inside and outside, where alpha is how much of the outside they get.
	const transition_batch = group.numBatchesA > 0 ? group.renderBatches?.[group.numBatchesA - 1] : undefined;
	const transition_end = transition_batch !== undefined ? transition_batch.lastVertex + 1 : 0;

	const count = group.vertices.length / 3;
	const light = new Float32Array(count * 3);
	let is_lit = false;

	for (let i = 0; i < count; i++) {
		const is_transition = i < transition_end;
		const alpha = colors !== undefined ? colors[i * 4 + 3] / 255 : 0;
		const interior = is_exterior ? 0 : is_transition ? 1 - alpha : 1;

		for (let channel = 0; channel < 3; channel++) {
			let value = colors !== undefined ? colors[i * 4 + channel] : 0;

			if (is_lightened)
				value *= 2;
			else if (is_transition)
				value = (value - (base >> channel * 8 & 0xFF)) * (1 - alpha);
			else
				value = value * (1 + alpha * 255 / 64) - (base >> channel * 8 & 0xFF);

			value = Math.min(Math.max(value, 0) + ambient[channel] * interior, 510);
			light[i * 3 + 2 - channel] = value / 255;
			is_lit ||= value >= MIN_VISIBLE_LIGHT;
		}
	}

	return is_lit ? light : null;
};

module.exports = { get_light_colors, get_blend_colors, get_baked_light };
