/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

const { IDENTITY_MAT4, mat4_multiply, mat4_from_translation, mat4_from_quat, mat4_from_scale, lerp, quat_slerp, find_keyframe } = require('./Transforms');

const OPACITY_SCALE = 32768;
const FULL_OPACITY = 32767;

const NO_TINT = [1, 1, 1];
const NO_TRANSLATION = [0, 0, 0];
const NO_ROTATION = [0, 0, 0, 1];
const NO_SCALING = [1, 1, 1];

const NO_WEIGHTS = [1, 1, 1];

// the weights of these texture units are only for their textures, such as those of skies, which
// fade from one to the next during the day. the surface itself does not fade along with the first.
const UNIT_FLAG_KEEP_OPACITY = 0x40;

const lerp_vec3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

const slerp = (a, b, t) => {
	const out = [0, 0, 0, 1];
	quat_slerp(out, a[0], a[1], a[2], a[3], b[0], b[1], b[2], b[3], t);
	return out;
};

// scratch matrices, shared across all models
const _s_matrix = new Float32Array(16);
const _s_step = new Float32Array(16);

const append_translation = (x, y, z) => {
	mat4_from_translation(_s_step, x, y, z);
	mat4_multiply(_s_matrix, _s_matrix, _s_step);
};

// textures turn and scale around their center
const append_centered = (set_step, value) => {
	append_translation(0.5, 0.5, 0);
	set_step(_s_step, ...value);
	mat4_multiply(_s_matrix, _s_matrix, _s_step);
	append_translation(-0.5, -0.5, 0);
};

// a track with less entries than there are animations uses the first for the rest
const get_entry = (track, anim_index) => anim_index < track.timestamps.length ? anim_index : 0;

/**
 * @typedef {object} Playback
 * @property {number} anim_index
 * @property {number} anim_time in milliseconds, like all of these
 * @property {number} anim_duration
 * @property {number[]} global_loops duration of the loops which do not depend on the animation
 * @property {Float32Array} global_seq_times
 */

/**
 * @param {M2Track} track
 * @param {Playback} playback
 * @param {number|number[]} neutral what to use without any keyframes
 * @param {function} interpolate
 * @returns {number|number[]}
 */
const get_track_value = (track, playback, neutral, interpolate) => {
	const { globalSeq } = track;
	const entry = get_entry(track, playback.anim_index);
	const timestamps = track.timestamps[entry];
	if (!(timestamps?.length > 0))
		return neutral;

	const is_global = globalSeq < playback.global_seq_times.length;
	const duration = is_global ? playback.global_loops[globalSeq] : playback.anim_duration;
	const time = duration === 0 ? 0 : (is_global ? playback.global_seq_times[globalSeq] : playback.anim_time);

	const values = track.values[entry];
	const frame = find_keyframe(timestamps, time);
	const start = timestamps[frame];
	if (track.interpolation === 0 || frame === timestamps.length - 1 || time <= start)
		return values[frame];

	return interpolate(values[frame], values[frame + 1], (time - start) / (timestamps[frame + 1] - start));
};

/**
 * Get if a track never changes anything during an animation.
 * @param {M2Track} track
 * @param {number} anim_index
 * @param {function} is_neutral called with each value
 * @returns {boolean}
 */
const is_neutral_track = (track, anim_index, is_neutral) => (track.values[get_entry(track, anim_index)] ?? []).every(is_neutral);

const is_opaque = value => value >= FULL_OPACITY;
const is_same_as = neutral => value => neutral.every((e, i) => e === value[i]);

/**
 * Tint, opacity, glow and movement of the textures of an M2 model, which change during its
 * animations. Previews and the map viewer both use this, with shaders that include
 * m2_material.inc.glsl and m2_texcoords.inc.glsl.
 */
class M2Effects {
	/**
	 * @param {M2Loader} m2
	 */
	constructor(m2) {
		this.colors = m2.colors;
		this.weights = m2.textureWeights;
		this.transforms = m2.textureTransforms;

		// as they are without any animation
		this.tints = new Float32Array(this.colors.length * 4).fill(1);
		this.tex_weights = new Float32Array(this.weights.length).fill(1);
		this.tex_matrices = new Float32Array(this.transforms.length * 16);

		for (let i = 0; i < this.transforms.length; i++)
			this.tex_matrices.set(IDENTITY_MAT4, i * 16);
	}

	/**
	 * Find out what a texture unit uses.
	 * @param {M2Loader} m2
	 * @param {object} [tex_unit]
	 * @returns {{ color_idx: number, opacity_idx: number, tex_weight_idxs: number[], tex_matrix_idxs: number[] }} -1 for nothing
	 */
	static get_indices(m2, tex_unit) {
		const find = (lookup, index, list) => lookup[index] < list.length ? lookup[index] : -1;

		const tex_weight_idxs = [0, 1, 2].map(i => find(m2.transparencyLookup, tex_unit?.textureWeightComboIndex + i, m2.textureWeights));

		return {
			color_idx: tex_unit?.colorIndex < m2.colors.length ? tex_unit.colorIndex : -1,
			opacity_idx: (tex_unit?.flags & UNIT_FLAG_KEEP_OPACITY) === 0 ? tex_weight_idxs[0] : -1,

			// how strong the shine of a texture is, or how much of it is visible
			tex_weight_idxs,
			tex_matrix_idxs: [0, 1].map(i => find(m2.textureTransformsLookup, tex_unit?.textureTransformComboIndex + i, m2.textureTransforms))
		};
	}

	/**
	 * Remove everything from draw calls that makes no difference during an animation. This is most
	 * of it, as nearly all models have an opacity but few of them change it.
	 * @param {object} draw_call with what get_indices() returns
	 * @param {number} anim_index
	 * @returns {boolean} true if there is anything left
	 */
	remove_neutral(draw_call, anim_index) {
		const is_used = {
			color: ({ color, alpha }) => !is_neutral_track(color, anim_index, is_same_as(NO_TINT)) || !is_neutral_track(alpha, anim_index, is_opaque),
			weight: track => !is_neutral_track(track, anim_index, is_opaque),
			transform: ({ translation, rotation, scaling }) =>
				!is_neutral_track(translation, anim_index, is_same_as(NO_TRANSLATION)) ||
				!is_neutral_track(rotation, anim_index, is_same_as(NO_ROTATION)) ||
				!is_neutral_track(scaling, anim_index, is_same_as(NO_SCALING))
		};

		const filter = (idx, list, check) => idx !== -1 && check(list[idx]) ? idx : -1;
		draw_call.color_idx = filter(draw_call.color_idx, this.colors, is_used.color);
		draw_call.opacity_idx = filter(draw_call.opacity_idx, this.weights, is_used.weight);
		draw_call.tex_weight_idxs = draw_call.tex_weight_idxs.map(idx => filter(idx, this.weights, is_used.weight));
		draw_call.tex_matrix_idxs = draw_call.tex_matrix_idxs.map(idx => filter(idx, this.transforms, is_used.transform));

		return [draw_call.color_idx, draw_call.opacity_idx, ...draw_call.tex_weight_idxs, ...draw_call.tex_matrix_idxs].some(idx => idx !== -1);
	}

	/**
	 * Show everything at its full strength.
	 */
	reset() {
		this.tints.fill(1);
		this.tex_weights.fill(1);
	}

	/**
	 * @param {Playback} playback
	 */
	update(playback) {
		for (let i = 0; i < this.colors.length; i++) {
			const { color, alpha } = this.colors[i];
			this.tints.set(get_track_value(color, playback, NO_TINT, lerp_vec3), i * 4);
			this.tints[i * 4 + 3] = get_track_value(alpha, playback, FULL_OPACITY, lerp) / OPACITY_SCALE;
		}

		for (let i = 0; i < this.weights.length; i++)
			this.tex_weights[i] = get_track_value(this.weights[i], playback, FULL_OPACITY, lerp) / OPACITY_SCALE;

		for (let i = 0; i < this.transforms.length; i++) {
			const { translation, rotation, scaling } = this.transforms[i];
			_s_matrix.set(IDENTITY_MAT4);

			if (rotation.values.length > 0)
				append_centered(mat4_from_quat, get_track_value(rotation, playback, NO_ROTATION, slerp));

			if (scaling.values.length > 0)
				append_centered(mat4_from_scale, get_track_value(scaling, playback, NO_SCALING, lerp_vec3));

			if (translation.values.length > 0)
				append_translation(...get_track_value(translation, playback, NO_TRANSLATION, lerp_vec3));

			this.tex_matrices.set(_s_matrix, i * 16);
		}
	}

	_get_weight(idx) {
		return idx === -1 ? 1 : this.tex_weights[idx];
	}

	/**
	 * @param {object} draw_call with what get_indices() returns
	 * @returns {number} 0 if it is invisible
	 */
	get_opacity({ color_idx, opacity_idx }) {
		return (color_idx === -1 ? 1 : this.tints[color_idx * 4 + 3]) * this._get_weight(opacity_idx);
	}

	/**
	 * Set the uniforms for a draw call.
	 * @param {ShaderProgram} shader
	 * @param {object} draw_call with what get_indices() returns
	 * @returns {boolean} false if it is invisible, and should not be drawn
	 */
	apply(shader, draw_call) {
		const { color_idx, tex_weight_idxs, tex_matrix_idxs } = draw_call;
		const get_matrix = idx => idx === -1 ? IDENTITY_MAT4 : this.tex_matrices.subarray(idx * 16, (idx + 1) * 16);

		const opacity = this.get_opacity(draw_call);
		if (opacity <= 0)
			return false;

		const ofs = color_idx * 4;
		const [r, g, b] = color_idx === -1 ? NO_TINT : this.tints.subarray(ofs, ofs + 3);
		shader.set_uniform_4f('u_mesh_color', r, g, b, opacity);
		shader.set_uniform_3f('u_tex_sample_alpha', ...tex_weight_idxs.map(idx => this._get_weight(idx)));
		shader.set_uniform_mat4('u_tex_matrix1', false, get_matrix(tex_matrix_idxs[0]));
		shader.set_uniform_mat4('u_tex_matrix2', false, get_matrix(tex_matrix_idxs[1]));
		return true;
	}

	/**
	 * Set the uniforms for draw calls without any effects.
	 * @param {ShaderProgram} shader
	 */
	static apply_none(shader) {
		shader.set_uniform_4f('u_mesh_color', ...NO_TINT, 1);
		shader.set_uniform_3f('u_tex_sample_alpha', ...NO_WEIGHTS);
		shader.set_uniform_mat4('u_tex_matrix1', false, IDENTITY_MAT4);
		shader.set_uniform_mat4('u_tex_matrix2', false, IDENTITY_MAT4);
	}
}

module.exports = M2Effects;
