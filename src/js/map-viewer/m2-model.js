/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

const VertexArray = require('../3D/gl/VertexArray');
const UniformBuffer = require('../3D/gl/UniformBuffer');
const GLTexture = require('../3D/gl/GLTexture');
const ShaderMapper = require('../3D/ShaderMapper');
const M2Effects = require('../3D/M2Effects');
const { NO_GLOBAL_SEQUENCE, resolve_animation_alias } = require('../3D/loaders/M2Generics');
const { MAX_BONES, VERTEX_SHADER_IDS, PIXEL_SHADER_IDS, M2BLEND_TO_EGX } = require('../3D/M2Shaders');
const { IDENTITY_MAT4, mat4_multiply, mat4_from_translation, mat4_from_quat, mat4_from_scale, lerp, quat_slerp, find_keyframe } = require('../3D/Transforms');

// M2 models of the map viewer, both doodads and skyboxes.

const M2_VERTEX_STRIDE = 48;

/**
 * if a draw call is blended with what is behind it. everything else has to be drawn before.
 * @param {{ blend_mode: number }} dc
 * @returns {boolean}
 */
const is_transparent = dc => dc.blend_mode > 1;

// stand animation ID 0, fallback to closed (147)
const ANIM_STAND = 0;
const ANIM_CLOSED = 147;

/**
 * build interleaved vertex + index data from parsed M2 and Skin.
 * vertices are stored in raw wow local coords (un-swizzled from M2Loader output).
 * format: position(3f) + normal(3f) + bone_idx(4ub) + bone_weight(4ub) + uv(2f) + uv2(2f) = 48 bytes
 */
function build_model_geometry(m2, skin) {
	const vertex_count = m2.vertices.length / 3;
	if (vertex_count === 0)
		return null;

	const vertex_data = new ArrayBuffer(vertex_count * M2_VERTEX_STRIDE);
	const view = new DataView(vertex_data);
	const has_bones = m2.boneIndices && m2.boneWeights;

	for (let i = 0; i < vertex_count; i++) {
		const offset = i * M2_VERTEX_STRIDE;
		const v = i * 3;
		const uv = i * 2;
		const bi = i * 4;

		view.setFloat32(offset, m2.vertices[v], true);
		view.setFloat32(offset + 4, m2.vertices[v + 1], true);
		view.setFloat32(offset + 8, m2.vertices[v + 2], true);

		view.setFloat32(offset + 12, m2.normals[v], true);
		view.setFloat32(offset + 16, m2.normals[v + 1], true);
		view.setFloat32(offset + 20, m2.normals[v + 2], true);

		if (has_bones) {
			view.setUint8(offset + 24, m2.boneIndices[bi]);
			view.setUint8(offset + 25, m2.boneIndices[bi + 1]);
			view.setUint8(offset + 26, m2.boneIndices[bi + 2]);
			view.setUint8(offset + 27, m2.boneIndices[bi + 3]);
			view.setUint8(offset + 28, m2.boneWeights[bi]);
			view.setUint8(offset + 29, m2.boneWeights[bi + 1]);
			view.setUint8(offset + 30, m2.boneWeights[bi + 2]);
			view.setUint8(offset + 31, m2.boneWeights[bi + 3]);
		}

		view.setFloat32(offset + 32, m2.uv[uv], true);
		view.setFloat32(offset + 36, m2.uv[uv + 1], true);

		view.setFloat32(offset + 40, m2.uv2[uv], true);
		view.setFloat32(offset + 44, m2.uv2[uv + 1], true);
	}

	// map triangle indices through skin indirection
	const index_data = new Uint16Array(skin.triangles.length);
	for (let i = 0; i < skin.triangles.length; i++)
		index_data[i] = skin.indices[skin.triangles[i]];

	return { vertex_data, index_data, index_count: index_data.length };
}

function sample_vec3(timestamps, values, time_ms) {
	if (!timestamps || timestamps.length === 0)
		return null;

	if (timestamps.length === 1 || time_ms <= timestamps[0])
		return values[0];

	if (time_ms >= timestamps[timestamps.length - 1])
		return values[values.length - 1];

	const frame = find_keyframe(timestamps, time_ms);
	const t0 = timestamps[frame];
	const t1 = timestamps[frame + 1];
	const dt = t1 - t0;
	const alpha = dt > 0 ? Math.min((time_ms - t0) / dt, 1) : 0;

	const v0 = values[frame];
	const v1 = values[frame + 1];

	return [
		lerp(v0[0], v1[0], alpha),
		lerp(v0[1], v1[1], alpha),
		lerp(v0[2], v1[2], alpha)
	];
}

function sample_quat(timestamps, values, time_ms) {
	if (!timestamps || timestamps.length === 0)
		return null;

	if (timestamps.length === 1 || time_ms <= timestamps[0])
		return values[0];

	if (time_ms >= timestamps[timestamps.length - 1])
		return values[values.length - 1];

	const frame = find_keyframe(timestamps, time_ms);
	const t0 = timestamps[frame];
	const t1 = timestamps[frame + 1];
	const dt = t1 - t0;
	const alpha = dt > 0 ? Math.min((time_ms - t0) / dt, 1) : 0;

	const q0 = values[frame];
	const q1 = values[frame + 1];

	const out = [0, 0, 0, 1];
	quat_slerp(out, q0[0], q0[1], q0[2], q0[3], q1[0], q1[1], q1[2], q1[3], alpha);
	return out;
}

// scratch matrices for bone computation (shared across all models)
const _s_local = new Float32Array(16);
const _s_trans = new Float32Array(16);
const _s_rot = new Float32Array(16);
const _s_scale = new Float32Array(16);
const _s_pivot = new Float32Array(16);
const _s_neg_pivot = new Float32Array(16);
const _s_result = new Float32Array(16);
const _s_calculated = new Uint8Array(MAX_BONES);

/**
 * find animation index by animation ID.
 * tries primary ID, then fallback ID, then returns -1.
 */
function find_anim_index(animations, primary_id, fallback_id) {
	if (!animations || animations.length === 0)
		return -1;

	let primary = -1;
	let fallback = -1;

	for (let i = 0; i < animations.length; i++) {
		if (animations[i].id === primary_id) {
			primary = i;
			break;
		}
		if (fallback_id !== undefined && animations[i].id === fallback_id)
			fallback = i;
	}

	if (primary >= 0)
		return primary;

	return fallback;
}

/**
 * get which keyframes of a track are for an animation. those with a global sequence only have one
 * list, which loops on its own during all of them.
 */
const get_track_index = (track, anim_idx) => track?.globalSeq < NO_GLOBAL_SEQUENCE ? 0 : anim_idx;

/**
 * compute bone matrices for a model at a given animation time.
 * writes results into the provided bone_matrices Float32Array.
 */
function compute_bone_matrices(bones, anim_idx, time_ms, bone_matrices, global_seq_times, global_loops) {
	const bone_count = Math.min(bones.length, MAX_BONES);
	_s_calculated.fill(0);

	const calc_bone = (idx) => {
		if (_s_calculated[idx])
			return;

		const bone = bones[idx];
		const parent_idx = bone.parentBone;

		if (parent_idx >= 0 && parent_idx < bone_count)
			calc_bone(parent_idx);

		const pivot = bone.pivot;
		const px = pivot[0], py = pivot[1], pz = pivot[2];

		// resolve effective time for tracks with global sequences
		const resolve_time = (track) => {
			const gs = track.globalSeq;
			if (gs !== undefined && global_loops && gs < global_loops.length) {
				const gs_dur = global_loops[gs];
				if (gs_dur > 0 && global_seq_times)
					return global_seq_times[gs] ?? 0;
			}
			return time_ms;
		};

		const trans_idx = get_track_index(bone.translation, anim_idx);
		const rot_idx = get_track_index(bone.rotation, anim_idx);
		const own_scale_idx = get_track_index(bone.scale, anim_idx);

		const has_trans = bone.translation?.timestamps?.[trans_idx]?.length > 0;
		const has_rot = bone.rotation?.timestamps?.[rot_idx]?.length > 0;
		const has_scale = bone.scale?.timestamps?.[own_scale_idx]?.length > 0;
		const has_scale_fb = !has_scale && anim_idx !== 0 && bone.scale?.timestamps?.[0]?.length > 0;
		const has_animation = has_trans || has_rot || has_scale || has_scale_fb;

		_s_local.set(IDENTITY_MAT4);

		if (has_animation) {
			mat4_from_translation(_s_pivot, px, py, pz);
			mat4_multiply(_s_result, _s_local, _s_pivot);
			_s_local.set(_s_result);

			if (has_trans) {
				const t_time = resolve_time(bone.translation);
				const ts = bone.translation.timestamps[trans_idx];
				const vals = bone.translation.values[trans_idx];
				const t = sample_vec3(ts, vals, t_time);
				if (t) {
					mat4_from_translation(_s_trans, t[0], t[1], t[2]);
					mat4_multiply(_s_result, _s_local, _s_trans);
					_s_local.set(_s_result);
				}
			}

			if (has_rot) {
				const r_time = resolve_time(bone.rotation);
				const ts = bone.rotation.timestamps[rot_idx];
				const vals = bone.rotation.values[rot_idx];
				const q = sample_quat(ts, vals, r_time);
				if (q) {
					mat4_from_quat(_s_rot, q[0], q[1], q[2], q[3]);
					mat4_multiply(_s_result, _s_local, _s_rot);
					_s_local.set(_s_result);
				}
			}

			if (has_scale || has_scale_fb) {
				const scale_idx = has_scale ? own_scale_idx : 0;
				const s_time = has_scale ? resolve_time(bone.scale) : 0;
				const ts = bone.scale.timestamps[scale_idx];
				const vals = bone.scale.values[scale_idx];
				const s = sample_vec3(ts, vals, s_time);
				if (s) {
					mat4_from_scale(_s_scale, s[0], s[1], s[2]);
					mat4_multiply(_s_result, _s_local, _s_scale);
					_s_local.set(_s_result);
				}
			}

			mat4_from_translation(_s_neg_pivot, -px, -py, -pz);
			mat4_multiply(_s_result, _s_local, _s_neg_pivot);
			_s_local.set(_s_result);
		}

		const offset = idx * 16;
		if (parent_idx >= 0 && parent_idx < bone_count) {
			const parent_offset = parent_idx * 16;
			const parent_mat = bone_matrices.subarray(parent_offset, parent_offset + 16);
			mat4_multiply(bone_matrices.subarray(offset, offset + 16), parent_mat, _s_local);
		} else {
			bone_matrices.set(_s_local, offset);
		}

		_s_calculated[idx] = 1;
	};

	for (let i = 0; i < bone_count; i++)
		calc_bone(i);
}

/**
 * build draw call descriptors from skin texture units. surfaces with several layers have one for
 * each, and those without any are not drawn by the game either.
 * resolves shader IDs, blend modes, material flags, texture fileDataIDs and effects.
 */
function build_draw_calls(m2, skin) {
	const draw_calls = [];

	for (const tex_unit of skin.textureUnits) {
		const submesh = skin.subMeshes[tex_unit.skinSectionIndex];
		if (!submesh)
			continue;

		const tex_file_ids = [0, 0, 0, 0];
		const tex_flags = [0, 0, 0, 0];
		const tex_keys = [0, 0, 0, 0];
		const texture_count = tex_unit.textureCount;

		for (let j = 0; j < Math.min(texture_count, 4); j++) {
			const tex = m2.textures[m2.textureCombos[tex_unit.textureComboIndex + j]];
			if (tex?.fileDataID > 0) {
				tex_file_ids[j] = tex.fileDataID;
				tex_flags[j] = tex.flags;
				tex_keys[j] = GLTexture.get_cache_key(tex.fileDataID, tex.flags & 0x1, tex.flags & 0x2);
			}
		}

		const vs_name = ShaderMapper.getVertexShader(texture_count, tex_unit.shaderID);
		const ps_name = ShaderMapper.getPixelShader(texture_count, tex_unit.shaderID);
		const mat = m2.materials?.[tex_unit.materialIndex];

		draw_calls.push({
			start: submesh.triangleStart,
			count: submesh.triangleCount,
			vertex_shader: VERTEX_SHADER_IDS[vs_name] ?? 0,
			pixel_shader: PIXEL_SHADER_IDS[ps_name] ?? 0,
			blend_mode: mat ? M2BLEND_TO_EGX[mat.blendingMode] ?? mat.blendingMode : 0,
			flags: mat?.flags ?? 0,
			priority: tex_unit.priority,
			layer: tex_unit.materialLayer,
			tex_file_ids,
			tex_flags,
			tex_keys,
			has_effects: false,
			...M2Effects.get_indices(m2, tex_unit)
		});
	}

	// opaque and alpha key first. the order of what is on top of them is part of the model
	return draw_calls.sort((a, b) => is_transparent(a) - is_transparent(b) || a.priority - b.priority || a.layer - b.layer);
}

/**
 * get the tints, glows and moving textures of draw calls. most models have none, so what never
 * changes anything is left out, to not calculate it for each frame.
 * @param {M2Loader} m2
 * @param {object[]} draw_calls from build_draw_calls()
 * @param {object} animation from load_animation()
 * @returns {M2Effects|null} null if there are none
 */
function create_effects(m2, draw_calls, animation) {
	const effects = new M2Effects(m2);
	for (const dc of draw_calls)
		dc.has_effects = effects.remove_neutral(dc, animation.anim_index);

	if (!draw_calls.some(dc => dc.has_effects))
		return null;

	effects.update(animation);
	return effects;
}

/**
 * read the animation of a model which is not doing anything.
 * @param {M2Loader} m2
 * @returns {Promise<{ bones: object[]|null, bone_count: number, anim_index: number, anim_duration: number, anim_time: number, global_loops: number[], global_seq_times: Float32Array }>}
 */
async function load_animation(m2) {
	let bones = null;
	let bone_count = 0;
	let anim_index = -1;
	let anim_duration = 0;
	let global_loops = [];
	let global_seq_times = new Float32Array(0);

	if (m2.bones && m2.bones.length > 0) {
		bones = m2.bones;
		bone_count = Math.min(bones.length, MAX_BONES);
		global_loops = m2.globalLoops || [];
		global_seq_times = new Float32Array(global_loops.length);

		anim_index = find_anim_index(m2.animations, ANIM_STAND, ANIM_CLOSED);

		if (anim_index >= 0) {
			anim_index = resolve_animation_alias(m2.animations, anim_index);

			// load external .anim file if needed
			await m2.loadAnimsForIndex(anim_index);

			anim_duration = m2.animations[anim_index].duration ?? 0;
		}
	}

	return { bones, bone_count, anim_index, anim_duration, anim_time: 0, global_loops, global_seq_times };
}

/**
 * move the time of an animation on, and that of the loops which do not depend on it.
 * @param {object} animation from load_animation()
 * @param {number} delta_ms
 */
function advance_animation(animation, delta_ms) {
	animation.anim_time += delta_ms;
	if (animation.anim_duration > 0)
		animation.anim_time %= animation.anim_duration;

	const { global_loops, global_seq_times } = animation;
	for (let i = 0; i < global_seq_times.length; i++) {
		global_seq_times[i] += delta_ms;
		if (global_loops[i] > 0)
			global_seq_times[i] %= global_loops[i];
	}
}

/**
 * if the pose of a model stays the same during its animation. this is most of them, such as
 * rocks and furniture, as they often have a bone and an animation which does not move it.
 * @param {object[]} bones
 * @param {number} anim_index
 * @returns {boolean}
 */
function is_pose_fixed(bones, anim_index) {
	// compute_bone_matrices() only uses the time for tracks with several keyframes
	const is_fixed = track => !(track?.timestamps?.[get_track_index(track, anim_index)]?.length > 1);
	return bones.every(({ translation, rotation, scale }) => is_fixed(translation) && is_fixed(rotation) && is_fixed(scale));
}

/**
 * get the textures of draw calls that still have to be read.
 * @param {object[]} draw_calls
 * @param {Map<number, { texture: GLTexture, ref_count: number }>} texture_cache
 * @returns {Map<number, { file_data_id: number, flags: number, blp: BLPFile|null }>} by key of the cache, blp is for the caller to set
 */
function get_texture_loads(draw_calls, texture_cache) {
	const texture_loads = new Map();
	for (const dc of draw_calls) {
		for (let j = 0; j < 4; j++) {
			const key = dc.tex_keys[j];
			if (key > 0 && !texture_loads.has(key) && !texture_cache.has(key))
				texture_loads.set(key, { file_data_id: dc.tex_file_ids[j], flags: dc.tex_flags[j], blp: null });
		}
	}

	return texture_loads;
}

/**
 * add textures to a cache, or a reference if they are in there by now.
 * @param {GLContext} ctx
 * @param {Map<number, { flags: number, blp: BLPFile|null }>} texture_loads from get_texture_loads()
 * @param {Map<number, { texture: GLTexture, ref_count: number }>} texture_cache
 * @returns {Set<number>} their keys in the cache
 */
function upload_textures(ctx, texture_loads, texture_cache) {
	const texture_keys = new Set();
	for (const [key, tex_load] of texture_loads) {
		texture_keys.add(key);
		let cached = texture_cache.get(key);
		if (cached) {
			cached.ref_count++;
		} else {
			const gl_tex = new GLTexture(ctx);
			if (tex_load.blp)
				gl_tex.set_blp(tex_load.blp, { flags: tex_load.flags });

			cached = { texture: gl_tex, ref_count: 1 };
			texture_cache.set(key, cached);
		}
	}

	return texture_keys;
}

/**
 * upload the geometry of a model, to be drawn once for each matrix in its instance buffer.
 * @param {GLContext} ctx
 * @param {{ vertex_data: ArrayBuffer, index_data: Uint16Array }} geometry from build_model_geometry()
 * @param {Float32Array|number} instance_data matrices, or how many bytes to reserve for them
 * @returns {{ vao: VertexArray, instance_buffer: WebGLBuffer }}
 */
function create_model_vao(ctx, geometry, instance_data) {
	const gl = ctx.gl;
	const vao = new VertexArray(ctx);
	vao.bind();

	// vertex buffer
	vao.set_vertex_buffer(geometry.vertex_data);

	// vertex format: pos(3f) + normal(3f) + bone_idx(4ub) + bone_weight(4ub) + uv(2f) + uv2(2f) = 48 bytes
	const stride = M2_VERTEX_STRIDE;
	gl.enableVertexAttribArray(0);
	gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
	gl.enableVertexAttribArray(1);
	gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 12);
	gl.enableVertexAttribArray(2);
	gl.vertexAttribIPointer(2, 4, gl.UNSIGNED_BYTE, stride, 24);
	gl.enableVertexAttribArray(3);
	gl.vertexAttribPointer(3, 4, gl.UNSIGNED_BYTE, true, stride, 28);
	gl.enableVertexAttribArray(4);
	gl.vertexAttribPointer(4, 2, gl.FLOAT, false, stride, 32);
	gl.enableVertexAttribArray(5);
	gl.vertexAttribPointer(5, 2, gl.FLOAT, false, stride, 40);

	// index buffer
	vao.set_index_buffer(geometry.index_data);

	// instance buffer with model matrix attribs (locations 6-9)
	const instance_buffer = gl.createBuffer();
	gl.bindBuffer(gl.ARRAY_BUFFER, instance_buffer);
	gl.bufferData(gl.ARRAY_BUFFER, instance_data, gl.DYNAMIC_DRAW);

	for (let i = 0; i < 4; i++) {
		const loc = 6 + i;
		gl.enableVertexAttribArray(loc);
		gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, 64, i * 16);
		gl.vertexAttribDivisor(loc, 1);
	}

	return { vao, instance_buffer };
}

/**
 * create the buffer for the bones of a model, in the pose at the start of its animation.
 * @param {GLContext} ctx
 * @param {{ bones: object[], bone_count: number, anim_index: number, global_loops: number[], global_seq_times: Float32Array }} model
 * @returns {{ ubo: UniformBuffer, bone_matrices: Float32Array }}
 */
function create_bone_buffer(ctx, { bones, bone_count, anim_index, global_loops, global_seq_times }) {
	const ubo = new UniformBuffer(ctx, MAX_BONES * 64); // 256 mat4 * 64 bytes
	const bone_matrices = new Float32Array(bone_count * 16);

	for (let i = 0; i < bone_count; i++)
		bone_matrices.set(IDENTITY_MAT4, i * 16);

	if (anim_index >= 0)
		compute_bone_matrices(bones, anim_index, 0, bone_matrices, global_seq_times, global_loops);

	ubo.set_mat4_array(0, bone_matrices, bone_count);
	ubo.upload();

	return { ubo, bone_matrices };
}

module.exports = {
	build_model_geometry,
	compute_bone_matrices,
	is_transparent,
	build_draw_calls,
	create_effects,
	load_animation,
	advance_animation,
	is_pose_fixed,
	get_texture_loads,
	upload_textures,
	create_model_vao,
	create_bone_buffer
};
