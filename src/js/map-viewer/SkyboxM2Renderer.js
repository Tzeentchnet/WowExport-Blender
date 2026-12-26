/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>
	License: MIT

	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
*/

const core = require('../core');
const Shaders = require('../3D/Shaders');
const GLTexture = require('../3D/gl/GLTexture');
const BLPFile = require('../casc/blp');
const M2Loader = require('../3D/loaders/M2Loader');
const log = require('../log');
const { ALPHA_TEST_VALUE } = require('../3D/M2Shaders');
const { IDENTITY_MAT4 } = require('../3D/Transforms');
const { build_model_geometry, compute_bone_matrices, build_draw_calls, load_animation, get_texture_loads, upload_textures, create_model_vao, create_bone_buffer } = require('./m2-model');


class SkyboxM2Renderer {
	constructor(gl_context) {
		this.ctx = gl_context;
		this.gl = gl_context.gl;
		this.shader = Shaders.create_program(gl_context, 'mpv_m2');
		this._casc = core.view.casc;

		this._texture_cache = new Map();
		this._default_texture = this._create_default_texture();

		// current loaded model state
		this._file_data_id = 0;
		this._flags = 0;
		this._vao = null;
		this._instance_buffer = null;
		this._draw_calls = null;
		this._texture_ids = null;

		// animation state
		this._bones = null;
		this._bone_count = 0;
		this._bone_ubo = null;
		this._bone_matrices = null;
		this._anim_index = -1;
		this._anim_duration = 0;
		this._anim_time = 0;
		this._global_loops = null;
		this._global_seq_times = null;

		// loading state
		this._loading_id = 0;
		this._disposed = false;

		// model matrix (set to camera position each frame)
		this._model_matrix = new Float32Array(IDENTITY_MAT4);

		this.shader.bind_uniform_block('BoneMatrices', 0);
	}

	_create_default_texture() {
		const tex = new GLTexture(this.ctx);
		tex.set_rgba(new Uint8Array([255, 255, 255, 255]), 1, 1, { has_alpha: false });
		return tex;
	}

	get is_loaded() {
		return this._vao !== null;
	}

	get is_loading() {
		return this._loading_id > 0;
	}

	/**
	 * set the active skybox model. if file_data_id differs from current,
	 * disposes old model and starts loading the new one.
	 * @param {number} file_data_id - M2 fileDataID (0 to clear)
	 * @param {number} flags - LightSkybox.Flags
	 */
	set_model(file_data_id, flags) {
		if (file_data_id === this._file_data_id) {
			this._flags = flags;
			return;
		}

		this._dispose_model();

		if (file_data_id <= 0) {
			this._file_data_id = 0;
			this._flags = 0;
			return;
		}

		this._file_data_id = file_data_id;
		this._flags = flags;
		this._loading_id = file_data_id;
		this._load_model(file_data_id);
	}

	async _load_model(file_data_id) {
		try {
			const file = await this._casc.getFile(file_data_id);

			if (this._disposed || this._loading_id !== file_data_id)
				return;

			const m2 = new M2Loader(file);
			await m2.load();

			if (!m2.vertices || m2.vertices.length === 0 || this._disposed || this._loading_id !== file_data_id)
				return;

			const skins = m2.skins;
			if (!skins || skins.length === 0)
				return;

			const skin = skins[0];
			if (!skin.isLoaded)
				await skin.load();

			if (!skin.isLoaded || this._disposed || this._loading_id !== file_data_id)
				return;

			const animation = await load_animation(m2);

			const geo = build_model_geometry(m2, skin);
			if (!geo || this._disposed || this._loading_id !== file_data_id)
				return;

			const draw_calls = build_draw_calls(m2, skin);

			// fetch textures
			const texture_loads = get_texture_loads(draw_calls, this._texture_cache);

			for (const [fid, entry] of texture_loads) {
				if (this._disposed || this._loading_id !== file_data_id)
					return;

				try {
					const data = await this._casc.getFile(fid);
					entry.blp = new BLPFile(data);
				} catch (e) {
					log.write('Failed to load skybox texture ' + fid + ': ' + e.message);
				}
			}

			if (this._disposed || this._loading_id !== file_data_id)
				return;

			this._upload_model(geo, draw_calls, texture_loads, animation);
		} catch (e) {
			log.write('Failed to load skybox M2 ' + file_data_id + ': ' + e.message);
		}

		if (this._loading_id === file_data_id)
			this._loading_id = 0;
	}

	_upload_model(geo, draw_calls, texture_loads, animation) {
		// single instance for model matrix
		const { vao, instance_buffer } = create_model_vao(this.ctx, geo, this._model_matrix);

		const texture_ids = upload_textures(this.ctx, texture_loads, this._texture_cache);

		this._vao = vao;
		this._instance_buffer = instance_buffer;
		this._draw_calls = draw_calls;
		this._texture_ids = texture_ids;

		// animation
		this._bones = animation.bones;
		this._bone_count = animation.bone_count;
		this._anim_index = animation.anim_index;
		this._anim_duration = animation.anim_duration;
		this._anim_time = 0;
		this._global_loops = animation.global_loops;
		this._global_seq_times = animation.global_seq_times;

		if (animation.bone_count > 0) {
			const { ubo, bone_matrices } = create_bone_buffer(this.ctx, animation);
			this._bone_ubo = ubo;
			this._bone_matrices = bone_matrices;
		}
	}

	/**
	 * update animation and model matrix.
	 * @param {Float32Array} camera_pos - viewer camera position
	 * @param {number} delta_time - seconds since last frame
	 * @param {number} time_of_day - 0-2880 half-minutes
	 */
	update(camera_pos, delta_time, time_of_day) {
		if (!this._vao)
			return;

		// position model at camera (skybox follows camera)
		this._model_matrix[12] = camera_pos[0];
		this._model_matrix[13] = camera_pos[1];
		this._model_matrix[14] = camera_pos[2];

		// upload model matrix to instance buffer
		const gl = this.gl;
		gl.bindBuffer(gl.ARRAY_BUFFER, this._instance_buffer);
		gl.bufferSubData(gl.ARRAY_BUFFER, 0, this._model_matrix);

		// update animation
		if (this._bone_ubo && this._anim_index >= 0)
			this._update_animation(delta_time, time_of_day);
	}

	_update_animation(delta_time, time_of_day) {
		const animate_with_tod = (this._flags & 0x1) !== 0;

		if (animate_with_tod) {
			// drive animation by time-of-day percentage
			const pct = time_of_day / 2880.0;
			this._anim_time = this._anim_duration > 0 ? pct * this._anim_duration : 0;
		} else {
			// real-time animation
			const dt_ms = delta_time * 1000;
			this._anim_time += dt_ms;
			if (this._anim_duration > 0)
				this._anim_time %= this._anim_duration;
		}

		// advance global sequence timers (always real-time)
		if (this._global_seq_times) {
			const dt_ms = delta_time * 1000;
			for (let i = 0; i < this._global_seq_times.length; i++) {
				this._global_seq_times[i] += dt_ms;
				const gs_dur = this._global_loops[i];
				if (gs_dur > 0)
					this._global_seq_times[i] %= gs_dur;
			}
		}

		compute_bone_matrices(
			this._bones, this._anim_index, this._anim_time,
			this._bone_matrices, this._global_seq_times, this._global_loops
		);

		this._bone_ubo.set_mat4_array(0, this._bone_matrices, this._bone_count);
		this._bone_ubo.upload();
	}

	/**
	 * render the skybox M2 model.
	 * renders with: no depth write, no fog, no scene lighting, far depth range.
	 */
	render(view_matrix, projection_matrix) {
		if (!this._vao || !this._draw_calls)
			return;

		const gl = this.gl;
		const ctx = this.ctx;
		const shader = this.shader;

		shader.use();
		shader.set_uniform_mat4('u_view', false, view_matrix);
		shader.set_uniform_mat4('u_projection', false, projection_matrix);
		shader.set_uniform_1f('u_alpha_test', ALPHA_TEST_VALUE);
		shader.set_uniform_4f('u_mesh_color', 1, 1, 1, 1);

		shader.set_uniform_1i('u_texture1', 0);
		shader.set_uniform_1i('u_texture2', 1);
		shader.set_uniform_1i('u_texture3', 2);
		shader.set_uniform_1i('u_texture4', 3);

		// skybox: unlit, no fog
		shader.set_uniform_1i('u_lighting_enabled', 0);
		shader.set_uniform_1f('u_fog_enabled', 0.0);

		// no depth write; depth test on so dome geometry self-occludes correctly
		ctx.set_depth_test(true);
		ctx.set_depth_write(false);

		// push skybox to far depth range
		gl.depthRange(0.997, 1.0);

		this._vao.bind();

		if (this._bone_ubo) {
			this._bone_ubo.bind(0);
			shader.set_uniform_1i('u_bone_count', this._bone_count);
		} else {
			shader.set_uniform_1i('u_bone_count', 0);
		}

		for (const dc of this._draw_calls) {
			shader.set_uniform_1i('u_vertex_shader', dc.vertex_shader);
			shader.set_uniform_1i('u_pixel_shader', dc.pixel_shader);
			shader.set_uniform_1i('u_blend_mode', dc.blend_mode);
			shader.set_uniform_1i('u_apply_lighting', 0);

			ctx.apply_blend_mode(dc.blend_mode);

			if (dc.flags & 0x04)
				ctx.set_cull_face(false);
			else {
				ctx.set_cull_face(true);
				ctx.set_cull_mode(gl.BACK);
			}

			for (let t = 0; t < 4; t++) {
				const file_id = dc.tex_file_ids[t];
				const cached = file_id > 0 ? this._texture_cache.get(file_id) : null;
				const tex = cached?.texture ?? this._default_texture;
				tex.bind(t);
			}

			gl.drawElementsInstanced(gl.TRIANGLES, dc.count, this._vao.index_type, dc.start * 2, 1);
		}

		// restore state
		gl.depthRange(0.0, 1.0);
		ctx.set_blend(false);
		ctx.set_depth_test(true);
		ctx.set_depth_write(true);
		ctx.set_cull_face(false);
	}

	_dispose_model() {
		if (this._vao) {
			this._vao.dispose();
			this._vao = null;
		}

		if (this._instance_buffer) {
			this.gl.deleteBuffer(this._instance_buffer);
			this._instance_buffer = null;
		}

		if (this._bone_ubo) {
			this._bone_ubo.dispose();
			this._bone_ubo = null;
		}

		if (this._texture_ids) {
			for (const fid of this._texture_ids) {
				const cached = this._texture_cache.get(fid);
				if (!cached)
					continue;

				cached.ref_count--;
				if (cached.ref_count <= 0) {
					cached.texture.dispose();
					this._texture_cache.delete(fid);
				}
			}
			this._texture_ids = null;
		}

		this._draw_calls = null;
		this._bones = null;
		this._bone_count = 0;
		this._bone_matrices = null;
		this._anim_index = -1;
		this._anim_duration = 0;
		this._anim_time = 0;
		this._global_loops = null;
		this._global_seq_times = null;
		this._model_matrix.set(IDENTITY_MAT4);
	}

	dispose() {
		this._disposed = true;
		this._loading_id = 0;
		this._dispose_model();

		for (const cached of this._texture_cache.values())
			cached.texture.dispose();

		this._texture_cache.clear();

		if (this._default_texture) {
			this._default_texture.dispose();
			this._default_texture = null;
		}

		if (this.shader) {
			Shaders.unregister(this.shader);
			this.shader.dispose();
			this.shader = null;
		}
	}
}

module.exports = SkyboxM2Renderer;
