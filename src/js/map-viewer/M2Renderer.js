/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>
	License: MIT

	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
*/

const constants = require('../constants');
const M2Loader = require('../3D/loaders/M2Loader');
const ADTLoader = require('../3D/loaders/ADTLoader');
const listfile = require('../casc/listfile');
const log = require('../log');
const M2Effects = require('../3D/M2Effects');
const { ALPHA_TEST_VALUE } = require('../3D/M2Shaders');
const { get_placement_matrix } = require('../3D/Transforms');
const MapObjectRenderer = require('./MapObjectRenderer');
const { build_model_geometry, compute_bone_matrices, build_draw_calls, is_transparent, create_effects, load_animation, advance_animation, is_pose_fixed, get_texture_loads, upload_textures, create_model_vao, create_bone_buffer } = require('./m2-model');
const { set_scene_uniforms } = require('./scene-uniforms');
const { get_frustum_planes, is_sphere_visible, get_vertex_box, get_box_sphere, set_world_sphere } = require('./culling');

const MAP_COORD_BASE = constants.GAME.MAP_COORD_BASE;
const MAX_M2_CONCURRENT = 8;
const MAX_WAITING_UPLOADS = 32;
const CAMERA_DIRTY_THRESHOLD_SQ = 33.33 * 33.33;

// the bounding box of a few models is slightly too small for their animation.
const BOUNDS_MARGIN = 1.2;

const BBOX_COLOR = new Float32Array([1, 1, 1]);

/**
 * get a sphere around a model which holds for its entire animation, as [x, y, z, radius].
 * vertices alone are not enough: they are only a single pose, which others can be far outside of.
 */
function get_model_sphere(vertices, bounding_box) {
	const box = get_vertex_box(vertices);

	if (bounding_box) {
		for (let i = 0; i < 3; i++) {
			box[i] = Math.min(box[i], bounding_box.min[i]);
			box[i + 3] = Math.max(box[i + 3], bounding_box.max[i]);
		}
	}

	return get_box_sphere(box, BOUNDS_MARGIN);
}

class M2Renderer extends MapObjectRenderer {
	constructor(gl_context) {
		super(gl_context, {
			shader: 'mpv_m2',
			render_distance: 500,
			max_obj0_loads: 4,
			selection_color: BBOX_COLOR
		});

		this._model_load_queue = [];
		this._model_loading = new Set();

		// either all models, or only those whose instances have changed
		this._instances_dirty = false;
		this._outdated_models = new Set();
		this._visible_matrices = new Float32Array(0);

		// bind bone UBO block
		this.shader.bind_uniform_block('BoneMatrices', 0);
	}

	get model_count() {
		let count = 0;
		for (const entry of this._model_cache.values()) {
			if (entry.vao)
				count++;
		}
		return count;
	}

	get instance_count() {
		let count = 0;
		for (const entry of this._model_cache.values())
			count += entry.instance_count;
		return count;
	}

	get loading_count() {
		return this._obj0_load_queue.length + this._obj0_loading.size
			+ this._model_load_queue.length + this._model_loading.size
			+ this._upload_queue.length;
	}

	on_tile_unloaded(key) {
		const data = this._tile_data.get(key);
		if (!data)
			return;

		this._obj0_loading.delete(key);

		if (data.placements) {
			const model_ids = new Set();
			for (const p of data.placements)
				model_ids.add(p.file_data_id);

			for (const id of model_ids) {
				const entry = this._model_cache.get(id);
				if (!entry)
					continue;

				entry.tile_instances.delete(key);
				entry.ref_count--;
				this._outdated_models.add(entry);

				if (entry.ref_count <= 0)
					this._dispose_model(id);
			}

			this._release_placements(data.placements);
		}

		this._tile_data.delete(key);
	}

	update(camera_pos, delta_time = 0) {
		if (this._disposed)
			return;

		this._process_uploads();

		if (this.enabled) {
			this._pump_obj0_queue();
			this._pump_model_queue();
		}

		const dx = camera_pos[0] - this._last_cam[0];
		const dy = camera_pos[1] - this._last_cam[1];
		const dz = camera_pos[2] - this._last_cam[2];

		if (dx * dx + dy * dy + dz * dz > CAMERA_DIRTY_THRESHOLD_SQ) {
			this._instances_dirty = true;
			this._last_cam.set(camera_pos);

			if (this.enabled)
				this._queue_in_range_models();
		}

		// the same position for all models, or some would be visible further away than others
		if (this._instances_dirty) {
			this._rebuild_instance_buffers(this._last_cam);
		} else {
			for (const entry of this._outdated_models)
				this._rebuild_instance_buffer(entry, this._last_cam);
		}

		this._outdated_models.clear();

		if (delta_time > 0)
			this._advance_animations(delta_time);
	}

	/**
	 * find out what is visible and upload it. this has to be done before anything is drawn, as some
	 * graphics drivers are slow if uploads and drawing take turns.
	 */
	prepare(view, proj) {
		if (!this.enabled)
			return;

		this._cull_instances(view, proj);
		this._update_poses();
	}

	/**
	 * draw either the opaque or the transparent parts of all models. the opaque ones are first.
	 * @returns {number} count of visible models
	 */
	render(view, proj, scene_params, transparent) {
		if (!this.enabled)
			return 0;

		const gl = this.gl;
		const ctx = this.ctx;
		const shader = this.shader;

		shader.use();
		shader.set_uniform_mat4('u_view', false, view);
		shader.set_uniform_mat4('u_projection', false, proj);
		shader.set_uniform_1f('u_alpha_test', ALPHA_TEST_VALUE);
		M2Effects.apply_none(shader);

		shader.set_uniform_1i('u_texture1', 0);
		shader.set_uniform_1i('u_texture2', 1);
		shader.set_uniform_1i('u_texture3', 2);
		shader.set_uniform_1i('u_texture4', 3);

		set_scene_uniforms(shader, scene_params);

		let drawn = 0;
		let has_effects = false;

		for (const entry of this._model_cache.values()) {
			if (!entry.vao || entry.visible_count === 0)
				continue;

			drawn += entry.visible_count;

			const draw_calls = transparent ? entry.transparent_calls : entry.opaque_calls;
			if (draw_calls.length === 0)
				continue;

			entry.vao.bind();

			// bind bone UBO for this model
			if (entry.bone_ubo) {
				entry.bone_ubo.bind(0);
				shader.set_uniform_1i('u_bone_count', entry.bone_count);
			} else {
				shader.set_uniform_1i('u_bone_count', 0);
			}

			for (const dc of draw_calls) {
				if (dc.has_effects) {
					if (!entry.effects.apply(shader, dc))
						continue;
				} else if (has_effects) {
					M2Effects.apply_none(shader);
				}

				has_effects = dc.has_effects;
				shader.set_uniform_1i('u_vertex_shader', dc.vertex_shader);
				shader.set_uniform_1i('u_pixel_shader', dc.pixel_shader);
				shader.set_uniform_1i('u_blend_mode', dc.blend_mode);
				shader.set_uniform_1i('u_apply_lighting', (dc.flags & 0x1) ? 0 : 1);

				ctx.apply_blend_mode(dc.blend_mode);

				if (dc.flags & 0x04) {
					ctx.set_cull_face(false);
				} else {
					ctx.set_cull_face(true);
					ctx.set_cull_mode(gl.BACK);
				}

				if (dc.flags & 0x08)
					ctx.set_depth_test(false);
				else
					ctx.set_depth_test(true);

				if (dc.flags & 0x10)
					ctx.set_depth_write(false);
				else
					ctx.set_depth_write(true);

				for (let t = 0; t < 4; t++) {
					const key = dc.tex_keys[t];
					const cached = key > 0 ? this._texture_cache.get(key) : null;
					const tex = cached?.texture ?? this._default_texture;
					tex.bind(t);
				}

				gl.drawElementsInstanced(gl.TRIANGLES, dc.count, entry.vao.index_type, dc.start * 2, entry.visible_count);
			}
		}

		// reset state
		ctx.set_blend(false);
		ctx.set_depth_test(true);
		ctx.set_depth_write(true);
		ctx.set_cull_face(false);

		return drawn;
	}

	set_render_distance(value) {
		if (this.render_distance === value)
			return;

		this.render_distance = value;
		this._instances_dirty = true;

		if (this.enabled)
			this._queue_in_range_models();
	}

	set_enabled(val) {
		if (this.enabled === val)
			return;

		this.enabled = val;

		if (val) {
			// queue obj0 loading for tiles that arrived while disabled
			for (const [key, data] of this._tile_data) {
				if (!data.loaded && !this._obj0_loading.has(key))
					this._obj0_load_queue.push(key);
			}

			this._queue_in_range_models();
		}
	}

	add_instances(source_key, placements) {
		if (!placements || placements.length === 0)
			return;

		const by_model = new Map();
		for (const p of placements) {
			let arr = by_model.get(p.file_data_id);
			if (!arr) {
				arr = [];
				by_model.set(p.file_data_id, arr);
			}
			arr.push(p);
		}

		for (const [id, instances] of by_model) {
			let entry = this._model_cache.get(id);
			if (!entry) {
				entry = this._create_model_entry();
				this._model_cache.set(id, entry);
			}

			if (!entry.tile_instances.has(source_key))
				entry.ref_count++;

			entry.tile_instances.set(source_key, instances);
			this._outdated_models.add(entry);

			if (!entry.vao && !entry.queued && !this._model_loading.has(id) && this._has_in_range_instances(entry)) {
				entry.queued = true;
				this._model_load_queue.push(id);
			}
		}
	}

	remove_instances(source_key) {
		const to_dispose = [];

		for (const [id, entry] of this._model_cache) {
			if (!entry.tile_instances.has(source_key))
				continue;

			entry.tile_instances.delete(source_key);
			entry.ref_count--;
			this._outdated_models.add(entry);

			if (entry.ref_count <= 0)
				to_dispose.push(id);
		}

		for (const id of to_dispose)
			this._dispose_model(id);
	}

	_create_model_entry() {
		return {
			vao: null,
			index_count: 0,
			opaque_calls: null,
			transparent_calls: null,
			effects: null,
			texture_keys: null,
			instance_buffer: null,
			instance_count: 0,
			instance_matrices: null,
			instance_spheres: null,
			instance_visible: null,
			visible_count: 0,
			ref_count: 0,
			tile_instances: new Map(),
			bounding_box: null,
			sphere: null,
			queued: false,
			bones: null,
			bone_count: 0,
			bone_ubo: null,
			bone_matrices: null,
			anim_index: -1,
			anim_duration: 0,
			anim_time: 0,
			global_loops: [],
			global_seq_times: new Float32Array(0),
			pose_outdated: false,
			is_pose_fixed: false
		};
	}

	async _start_obj0_load(key) {
		this._obj0_loading.add(key);
		const tile = this._tile_data.get(key);

		try {
			const obj0_file = await this._casc.getFile(tile.obj0_id);

			if (!this._tile_data.has(key) || this._disposed) {
				this._obj0_loading.delete(key);
				return;
			}

			const obj_adt = new ADTLoader(obj0_file);
			obj_adt.loadObj();

			if (!obj_adt.models || obj_adt.models.length === 0) {
				this._obj0_loading.delete(key);
				tile.loaded = true;
				return;
			}

			const using_names = !!obj_adt.m2Names;
			const placements = [];

			for (const mddf of obj_adt.models) {
				let file_data_id;

				if (using_names) {
					const name = obj_adt.m2Names[obj_adt.m2Offsets[mddf.mmidEntry]];
					if (!name)
						continue;

					file_data_id = listfile.getByFilename(name);
				} else {
					file_data_id = mddf.mmidEntry;
				}

				if (!file_data_id || file_data_id <= 0)
					continue;

				const matrix = get_placement_matrix(mddf.position, mddf.rotation, mddf.scale);

				const world_pos = new Float32Array([
					MAP_COORD_BASE - mddf.position[0],
					mddf.position[1],
					MAP_COORD_BASE - mddf.position[2]
				]);

				placements.push(this._share_placement(mddf.uniqueId, { file_data_id, matrix, world_pos }));
			}

			tile.placements = placements;
			tile.loaded = true;

			// group by model and register in cache
			const by_model = new Map();
			for (const p of placements) {
				let arr = by_model.get(p.file_data_id);
				if (!arr) {
					arr = [];
					by_model.set(p.file_data_id, arr);
				}
				arr.push(p);
			}

			for (const [id, instances] of by_model) {
				let entry = this._model_cache.get(id);

				if (!entry) {
					entry = this._create_model_entry();
					this._model_cache.set(id, entry);
				}

				entry.ref_count++;
				entry.tile_instances.set(key, instances);
				this._outdated_models.add(entry);

				if (!entry.vao && !entry.queued && !this._model_loading.has(id) && this._has_in_range_instances(entry)) {
					entry.queued = true;
					this._model_load_queue.push(id);
				}
			}

		} catch (e) {
			log.write('Failed to load obj0 for tile ' + key + ': ' + e.message);
		}

		this._obj0_loading.delete(key);
	}

	_pump_model_queue() {
		while (this._model_loading.size < MAX_M2_CONCURRENT && this._upload_queue.length < MAX_WAITING_UPLOADS && this._model_load_queue.length > 0) {
			const id = this._model_load_queue.shift();
			const entry = this._model_cache.get(id);

			if (!entry || entry.vao || this._model_loading.has(id))
				continue;

			this._start_model_load(id);
		}
	}

	async _start_model_load(file_data_id) {
		this._model_loading.add(file_data_id);

		try {
			const file = await this._casc.getFile(file_data_id);

			if (this._disposed || !this._model_cache.has(file_data_id)) {
				this._model_loading.delete(file_data_id);
				return;
			}

			const m2 = new M2Loader(file);
			await m2.load();

			if (!m2.vertices || m2.vertices.length === 0) {
				this._model_loading.delete(file_data_id);
				return;
			}

			const skins = m2.skins;
			if (!skins || skins.length === 0) {
				this._model_loading.delete(file_data_id);
				return;
			}

			const skin = skins[0];
			if (!skin.isLoaded)
				await skin.load();

			if (!skin.isLoaded || this._disposed || !this._model_cache.has(file_data_id)) {
				this._model_loading.delete(file_data_id);
				return;
			}

			const animation = await load_animation(m2);

			const geo = build_model_geometry(m2, skin);
			if (!geo) {
				this._model_loading.delete(file_data_id);
				return;
			}

			const draw_calls = build_draw_calls(m2, skin);
			const effects = create_effects(m2, draw_calls, animation);

			// collect unique textures and fetch BLP data
			const texture_loads = get_texture_loads(draw_calls, this._texture_cache);

			// fetch and parse BLP files
			await Promise.all([...texture_loads.values()].map(async (texture_load) => {
				try {
					texture_load.blp = await this._load_texture(texture_load.file_data_id);
				} catch (e) {
					log.write('Failed to load M2 texture ' + texture_load.file_data_id + ': ' + e.message);
				}
			}));

			if (this._disposed || !this._model_cache.has(file_data_id)) {
				this._model_loading.delete(file_data_id);
				return;
			}

			// swizzle bounding box from M2 coords [X, Y, Z] to viewer coords [X, Z, -Y]
			const raw_bb = m2.boundingBox ?? null;
			const bounding_box = raw_bb ? {
				min: [raw_bb.min[0], raw_bb.min[2], -raw_bb.max[1]],
				max: [raw_bb.max[0], raw_bb.max[2], -raw_bb.min[1]]
			} : null;

			this._upload_queue.push({
				file_data_id, draw_calls, effects, texture_loads, bounding_box,
				sphere: get_model_sphere(m2.vertices, bounding_box),
				...animation,
				...geo
			});
		} catch (e) {
			log.write('Failed to load M2 model ' + file_data_id + ': ' + e.message);
		}

		this._model_loading.delete(file_data_id);
	}

	_upload_next() {
		const item = this._upload_queue.shift();
		const entry = this._model_cache.get(item.file_data_id);

		if (!entry)
			return;

		this._upload_model(entry, item);
		this._outdated_models.add(entry);
	}

	_upload_model(entry, data) {
		// with space for one instance
		const { vao, instance_buffer } = create_model_vao(this.ctx, data, 64);

		// upload textures to GPU
		const texture_keys = upload_textures(this.ctx, data.texture_loads, this._texture_cache);

		// ref-count textures already in cache (from other models)
		for (const dc of data.draw_calls) {
			for (let j = 0; j < 4; j++) {
				const key = dc.tex_keys[j];
				if (key > 0 && !texture_keys.has(key)) {
					const cached = this._texture_cache.get(key);
					if (cached) {
						cached.ref_count++;
						texture_keys.add(key);
					}
				}
			}
		}

		entry.vao = vao;
		entry.index_count = data.index_count;
		entry.opaque_calls = data.draw_calls.filter(dc => !is_transparent(dc));
		entry.transparent_calls = data.draw_calls.filter(is_transparent);
		entry.effects = data.effects;
		entry.texture_keys = texture_keys;
		entry.instance_buffer = instance_buffer;
		entry.bounding_box = data.bounding_box;
		entry.sphere = data.sphere;
		entry.queued = false;

		// animation state
		entry.bones = data.bones;
		entry.bone_count = data.bone_count;
		entry.anim_index = data.anim_index;
		entry.anim_duration = data.anim_duration;
		entry.anim_time = data.anim_time;
		entry.global_loops = data.global_loops;
		entry.global_seq_times = data.global_seq_times;

		if (data.bone_count > 0) {
			const { ubo, bone_matrices } = create_bone_buffer(this.ctx, data);
			entry.bone_ubo = ubo;
			entry.bone_matrices = bone_matrices;
			entry.is_pose_fixed = is_pose_fixed(data.bones, data.anim_index);
		} else {
			entry.bone_ubo = null;
			entry.bone_matrices = null;
		}
	}

	// only moves the time on, as poses are not needed for models which turn out to be off screen
	_advance_animations(dt) {
		for (const entry of this._model_cache.values()) {
			if (!entry.bone_ubo || entry.anim_index < 0 || entry.instance_count === 0)
				continue;

			advance_animation(entry, dt * 1000);
			entry.pose_outdated = true;
		}
	}

	_update_poses() {
		for (const entry of this._model_cache.values()) {
			if (!entry.pose_outdated || entry.visible_count === 0)
				continue;

			// these already have their only pose, but their textures can still move
			if (!entry.is_pose_fixed) {
				// compute bone matrices
				compute_bone_matrices(
					entry.bones, entry.anim_index, entry.anim_time,
					entry.bone_matrices, entry.global_seq_times, entry.global_loops
				);

				// upload to GPU
				entry.bone_ubo.set_mat4_array(0, entry.bone_matrices, entry.bone_count);
				entry.bone_ubo.upload();
			}

			entry.effects?.update(entry);
			entry.pose_outdated = false;
		}
	}

	_cull_instances(view, proj) {
		const planes = get_frustum_planes(this._frustum_planes, view, proj);

		for (const entry of this._model_cache.values()) {
			if (!entry.vao || entry.instance_count === 0)
				continue;

			const visible = entry.instance_visible;
			let changed = false;

			for (let i = 0; i < entry.instance_count; i++) {
				const is_visible = is_sphere_visible(planes, entry.instance_spheres, i * 4) ? 1 : 0;
				if (visible[i] !== is_visible) {
					visible[i] = is_visible;
					changed = true;
				}
			}

			if (changed)
				this._upload_visible_instances(entry);
		}
	}

	_upload_visible_instances(entry) {
		const matrices = this._visible_matrices;
		let count = 0;

		for (let i = 0; i < entry.instance_count; i++) {
			if (entry.instance_visible[i])
				matrices.set(entry.instance_matrices[i], count++ * 16);
		}

		entry.visible_count = count;
		if (count === 0)
			return;

		const gl = this.gl;
		gl.bindBuffer(gl.ARRAY_BUFFER, entry.instance_buffer);
		gl.bufferSubData(gl.ARRAY_BUFFER, 0, matrices, 0, count * 16);
	}

	_rebuild_instance_buffers(camera_pos) {
		this._instances_dirty = false;

		for (const entry of this._model_cache.values())
			this._rebuild_instance_buffer(entry, camera_pos);
	}

	_rebuild_instance_buffer(entry, camera_pos) {
		if (!entry.vao)
			return;

		const gl = this.gl;
		const rd_sq = this.render_distance * this.render_distance;

		// several tiles can have the same one
		const in_range = new Set();

		for (const instances of entry.tile_instances.values()) {
			for (const inst of instances) {
				const dx = inst.world_pos[0] - camera_pos[0];
				const dy = inst.world_pos[1] - camera_pos[1];
				const dz = inst.world_pos[2] - camera_pos[2];

				if (dx * dx + dy * dy + dz * dz <= rd_sq)
					in_range.add(inst.matrix);
			}
		}

		const matrices = [...in_range];
		const count = matrices.length;
		entry.instance_count = count;
		entry.instance_matrices = matrices;
		entry.instance_spheres = new Float32Array(count * 4);

		// nothing is visible yet, so that _cull_instances() fills the buffer
		entry.instance_visible = new Uint8Array(count);
		entry.visible_count = 0;

		if (count === 0)
			return;

		for (let i = 0; i < count; i++)
			set_world_sphere(entry.instance_spheres, i * 4, entry.sphere, matrices[i]);

		if (this._visible_matrices.length < count * 16)
			this._visible_matrices = new Float32Array(count * 16);

		gl.bindBuffer(gl.ARRAY_BUFFER, entry.instance_buffer);
		gl.bufferData(gl.ARRAY_BUFFER, count * 64, gl.DYNAMIC_DRAW);
	}

	_has_in_range_instances(entry) {
		const rd_sq = this.render_distance * this.render_distance;
		const cam = this._last_cam;

		for (const instances of entry.tile_instances.values()) {
			for (const inst of instances) {
				const dx = inst.world_pos[0] - cam[0];
				const dy = inst.world_pos[1] - cam[1];
				const dz = inst.world_pos[2] - cam[2];

				if (dx * dx + dy * dy + dz * dz <= rd_sq)
					return true;
			}
		}

		return false;
	}

	_queue_in_range_models() {
		for (const [id, entry] of this._model_cache) {
			if (entry.vao || entry.queued || this._model_loading.has(id))
				continue;

			if (this._has_in_range_instances(entry)) {
				entry.queued = true;
				this._model_load_queue.push(id);
			}
		}
	}

	_dispose_model(file_data_id) {
		const entry = this._model_cache.get(file_data_id);
		if (!entry)
			return;

		if (this._selected_id === file_data_id)
			this.deselect();

		this._release_textures(entry.texture_keys);

		if (entry.vao)
			entry.vao.dispose();

		if (entry.instance_buffer)
			this.gl.deleteBuffer(entry.instance_buffer);

		if (entry.bone_ubo)
			entry.bone_ubo.dispose();

		this._outdated_models.delete(entry);
		this._model_cache.delete(file_data_id);
	}

	pick(ray_origin, ray_dir) {
		let best_t = Infinity;
		let best_id = 0;
		let best_inst = null;
		const rd_sq = this.render_distance * this.render_distance;

		for (const [id, entry] of this._model_cache) {
			if (!entry.vao || !entry.bounding_box)
				continue;

			const bb = entry.bounding_box;

			for (const instances of entry.tile_instances.values()) {
				for (const inst of instances) {
					const dx = inst.world_pos[0] - this._last_cam[0];
					const dy = inst.world_pos[1] - this._last_cam[1];
					const dz = inst.world_pos[2] - this._last_cam[2];

					if (dx * dx + dy * dy + dz * dz > rd_sq)
						continue;

					const t = this._ray_aabb_test(ray_origin, ray_dir, bb, inst.matrix);
					if (t >= 0 && t < best_t) {
						best_t = t;
						best_id = id;
						best_inst = inst;
					}
				}
			}
		}

		if (best_inst) {
			this._selected_id = best_id;
			this._selected_instance = best_inst;
			this._update_bbox_vao();
			return { file_data_id: best_id, instance: best_inst, bounding_box: this._model_cache.get(best_id).bounding_box, t: best_t };
		}

		return null;
	}

	dispose() {
		this._model_load_queue.length = 0;
		this._model_loading.clear();

		super.dispose();
	}
}

module.exports = M2Renderer;
