/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const { NO_GLOBAL_SEQUENCE } = require('./loaders/M2Generics');
const ShaderMapper = require('./ShaderMapper');
const M2Effects = require('./M2Effects');

// Pixel shaders which fade one of their textures on its own, usually a glow.
const WEIGHTED_TEXTURES = {
	Combiners_Opaque_Mod2xNA_Alpha_Add: 2,
	Combiners_Opaque_AddAlpha_Wgt: 1,
	Combiners_Mod_AddAlpha_Wgt: 1,
	Combiners_Opaque_Mod2xNA_Alpha_UnshAlpha: 2
};

// Pixel shaders which fade from their first texture to the second and third, such as clouds which
// have another one for each time of the day.
const CROSSFADES = new Set(['Combiners_Mod_Dual_Crossfade', 'Combiners_Mod_Masked_Dual_Crossfade']);

const MAX_OPACITY = 32767;

const round = value => Math.round(value * 10000) / 10000;
const convert_opacity = value => round(Math.min(Math.max(value / MAX_OPACITY, 0), 1));
const convert_tint = value => Array.from(value, round);

const is_equal = (a, b) => String(a) === String(b);

/**
 * Get the keyframes of a track for an animation. A track with less entries than there are
 * animations uses the first for the rest, like in the preview.
 * @param {M2Track} [track]
 * @param {number} index
 * @param {function} convert
 * @returns {{ times: number[], values: Array }|null} Times are in seconds, null if there are none.
 */
const get_keyframes = (track, index, convert) => {
	const entry = index < track?.timestamps.length ? index : 0;
	const timestamps = track?.timestamps[entry];
	if (!(timestamps?.length > 0))
		return null;

	const values = track.values[entry].map(convert);
	if (values.every(value => is_equal(value, values[0])))
		return { times: [0], values: [values[0]] };

	return { times: timestamps.map(time => time / 1000), values };
};

// The value for models which are not animated. Some surfaces fade in at the start of an animation,
// so opacity is as high as it gets. Those which are hidden all the time remain so.
const get_highest = values => values && Math.max(...values);
const get_first = values => values?.[0];

const TINT = { convert: convert_tint, neutral: [1, 1, 1], get_still_value: get_first };
const OPACITY = { convert: convert_opacity, neutral: 1, get_still_value: get_highest };
const FADE = { convert: convert_opacity, neutral: 1, get_still_value: get_first };

/**
 * Collects the opacity and tint of the surfaces of models, which change during animations. These
 * have no equivalent in glTF, so they are attached as application-specific data.
 */
class SurfaceTracks {
	constructor() {
		this.tracks = [];
		this._indices = new Map();
	}

	/**
	 * Add a model.
	 * @param {object} model
	 * @param {M2Loader} model.m2
	 * @param {Array} model.animations
	 * @param {function} model.get_source - Maps the index of an animation to { colors, weights, index } with its tracks.
	 * @param {object} [model.still_source] - The same for how surfaces look when they are not animated, which is Stand if left out.
	 * @param {boolean} is_animated - Without this, everything is as it is during Stand.
	 * @returns {function} Gets { tint, opacity, glow, fades } for a texture unit, which are indices of
	 * this.tracks. Fades are for the second and third texture, null if these are at full strength.
	 */
	addModel({ m2, animations, get_source, still_source }, is_animated) {
		still_source ??= get_source(Math.max(animations.findIndex(e => e.id === 0 && e.variationIndex === 0), 0));
		const known = new Map();

		const add = (key, get_track, kind) => {
			if (!known.has(key)) {
				const track = this._describe(animations, still_source, get_source, get_track, kind, is_animated);
				known.set(key, track === null ? undefined : this._addTrack(track));
			}

			return known.get(key);
		};

		return texUnit => {
			const { color_idx, opacity_idx, tex_weight_idxs } = M2Effects.get_indices(m2, texUnit);
			const add_color = (name, kind) => color_idx === -1 ? undefined : add(name + color_idx, source => source.colors?.[color_idx][name], kind);
			const add_weight = (idx, name, kind) => idx === -1 ? undefined : add(name + idx, source => source.weights?.[idx], kind);

			const tint = add_color('color', TINT);
			const opacity = [add_color('alpha', OPACITY), add_weight(opacity_idx, 'weight', OPACITY)].filter(e => e !== undefined);

			const pixel_shader = texUnit && ShaderMapper.getPixelShader(texUnit.textureCount, texUnit.shaderID);
			const glow = add_weight(tex_weight_idxs[WEIGHTED_TEXTURES[pixel_shader]] ?? -1, 'weight', OPACITY);
			const fades = CROSSFADES.has(pixel_shader) ? tex_weight_idxs.slice(1).map(idx => add_weight(idx, 'fade', FADE) ?? null) : undefined;

			return { tint, opacity: opacity.length > 0 ? opacity : undefined, glow, fades };
		};
	}

	/**
	 * Surfaces which appear together often have tracks of their own, but with the same content.
	 * @private
	 * @param {object} track
	 * @returns {number}
	 */
	_addTrack(track) {
		const key = JSON.stringify(track);
		if (!this._indices.has(key))
			this._indices.set(key, this.tracks.push(track) - 1);

		return this._indices.get(key);
	}

	/**
	 * @private
	 * @returns {object|null} null if the track has no effect.
	 */
	_describe(animations, still_source, get_source, get_track, { convert, neutral, get_still_value }, is_animated) {
		const track = get_track(still_source);
		const interpolation = track?.interpolation === 0 ? 'STEP' : 'LINEAR';

		// this loops on its own, no matter which animation is playing
		if (track && track.globalSeq !== NO_GLOBAL_SEQUENCE) {
			const loop = get_keyframes(track, 0, convert);
			const value = loop?.values[0] ?? neutral;
			if (loop?.times.length > 1)
				return { value, interpolation, loop };

			return is_equal(value, neutral) ? null : { value };
		}

		const value = get_still_value(get_keyframes(track, still_source.index, convert)?.values) ?? neutral;
		if (is_animated) {
			const keyframes = animations.map((_, i) => {
				const source = get_source(i);
				return get_keyframes(get_track(source), source.index, convert);
			});

			// aliases have no data of their own and are not exported either
			const is_constant = keyframes.every((entry, i) =>
				(entry === null && (animations[i].flags & 0x40) !== 0) ||
				(entry?.values ?? [neutral]).every(e => is_equal(e, value)));

			if (!is_constant)
				return { value, interpolation, animations: keyframes };
		}

		return is_equal(value, neutral) ? null : { value };
	}
}

module.exports = SurfaceTracks;
