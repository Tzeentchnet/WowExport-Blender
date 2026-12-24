/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const { NO_GLOBAL_SEQUENCE } = require('./loaders/M2Generics');

const MAX_OPACITY = 32767;

const NO_TINT = [1, 1, 1];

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
	 * @param {boolean} is_animated - Without this, everything is as it is at the start of Stand.
	 * @returns {function} Gets { tint, opacity } for a texture unit, which are indices of this.tracks.
	 */
	addModel({ m2, animations, get_source }, is_animated) {
		const stand_index = Math.max(animations.findIndex(e => e.id === 0 && e.variationIndex === 0), 0);
		const known = new Map();

		const add = (key, get_track, convert, neutral) => {
			if (!known.has(key)) {
				const track = this._describe(animations, stand_index, get_source, get_track, convert, neutral, is_animated);
				known.set(key, track === null ? undefined : this._addTrack(track));
			}

			return known.get(key);
		};

		return texUnit => {
			const color = texUnit?.colorIndex;
			const weight = m2.transparencyLookup[texUnit?.textureWeightComboIndex];
			const opacity = [];
			let tint;

			if (color < m2.colors.length) {
				tint = add('tint' + color, source => source.colors?.[color].color, convert_tint, NO_TINT);
				opacity.push(add('alpha' + color, source => source.colors?.[color].alpha, convert_opacity, 1));
			}

			if (weight < m2.textureWeights.length)
				opacity.push(add('weight' + weight, source => source.weights?.[weight], convert_opacity, 1));

			const tracks = opacity.filter(e => e !== undefined);
			return { tint, opacity: tracks.length > 0 ? tracks : undefined };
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
	_describe(animations, stand_index, get_source, get_track, convert, neutral, is_animated) {
		const stand_source = get_source(stand_index);
		const track = get_track(stand_source);
		const interpolation = track?.interpolation === 0 ? 'STEP' : 'LINEAR';

		// this loops on its own, no matter which animation is playing
		if (track && track.globalSeq !== NO_GLOBAL_SEQUENCE) {
			const loop = get_keyframes(track, 0, convert);
			const value = loop?.values[0] ?? neutral;
			if (loop?.times.length > 1)
				return { value, interpolation, loop };

			return is_equal(value, neutral) ? null : { value };
		}

		const value = get_keyframes(track, stand_source.index, convert)?.values[0] ?? neutral;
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
