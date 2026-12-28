/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>
	License: MIT

	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
*/

const core = require('../core');
const constants = require('../constants');
const Shaders = require('../3D/Shaders');
const VertexArray = require('../3D/gl/VertexArray');
const GLTexture = require('../3D/gl/GLTexture');
const BLPFile = require('../casc/blp');
const WDCReader = require('../db/WDCReader');
const listfile = require('../casc/listfile');
const { LIQUID_CATEGORIES } = require('../wow/LiquidTypes');
const log = require('../log');
const { get_frustum_planes, is_box_visible } = require('./culling');
const { set_light_uniforms, set_fog_uniforms } = require('./scene-uniforms');

const TILE_SIZE = constants.GAME.TILE_SIZE;
const UNIT_SIZE = (TILE_SIZE / 16) / 8;
const LIQUID_VERTEX_STRIDE = 24; // pos(3f) + uv(2f) + depth(1f)
const MAX_TEXTURE_LOADS = 2;

// index 65535 has a special meaning in WebGL2, so no vertex can use it.
const MAX_BATCH_VERTICES = 65535;

const LIQUID_COLORS = {
	water: new Float32Array([0.0, 0.2, 0.5]),
	ocean: new Float32Array([0.0, 0.1, 0.4]),
	magma: new Float32Array([0.6, 0.15, 0.0]),
	slime: new Float32Array([0.2, 0.5, 0.1])
};

const MATERIAL_MAGMA = [2, 4];


function set_liquid_uniforms(shader, params) {
	set_light_uniforms(shader, params);

	const lc = params?.liquid_colors;
	if (lc) {
		shader.set_uniform_3fv('u_close_river_color', lc.close_river_color);
		shader.set_uniform_3fv('u_close_ocean_color', lc.close_ocean_color);
		shader.set_uniform_1f('u_river_shallow_alpha', lc.river_shallow_alpha);
		shader.set_uniform_1f('u_river_deep_alpha', lc.river_deep_alpha);
		shader.set_uniform_1f('u_ocean_shallow_alpha', lc.ocean_shallow_alpha);
		shader.set_uniform_1f('u_ocean_deep_alpha', lc.ocean_deep_alpha);
	}

	set_fog_uniforms(shader, params?.camera_pos, params?.fog_uniforms);
}

class LiquidRenderer {
	constructor(gl_context) {
		this.ctx = gl_context;
		this.gl = gl_context.gl;
		this.shader = Shaders.create_program(gl_context, 'mpv_liquid');
		this._casc = core.view.casc;

		this._tile_data = new Map();
		this._waiting_tiles = new Map(); // loaded, but their liquids are not built yet
		this._texture_cache = new Map();
		this._texture_load_queue = [];
		this._texture_loading = new Set();

		this._db_loaded = false;
		this._db_loading = false;
		this._db_failed = false;
		this._liquid_type_cache = new Map();

		this._default_texture = this._create_default_texture();

		this._frustum_planes = new Float32Array(24);

		this.enabled = true;
		this._disposed = false;
		this._start_time = performance.now();
	}

	_create_default_texture() {
		const tex = new GLTexture(this.ctx);
		tex.set_rgba(new Uint8Array([0, 0, 0, 0]), 1, 1, { has_alpha: true });
		return tex;
	}

	get instance_count() {
		let count = 0;
		for (const tile of this._tile_data.values())
			count += tile.instance_count;
		return count;
	}

	get loading_count() {
		return this._texture_load_queue.length + this._texture_loading.size;
	}

	async _ensure_db() {
		if (this._db_loaded || this._db_loading)
			return;

		this._db_loading = true;
		try {
			// load DB2 tables directly so getRow() is synchronous
			const lt = new WDCReader('DBFilesClient/LiquidType.db2');
			await lt.parse();
			lt.preload();
			this._liquid_type_db = lt;

			try {
				const lo = new WDCReader('DBFilesClient/LiquidObject.db2');
				await lo.parse();
				lo.preload();
				this._liquid_object_db = lo;
			} catch {
				// LiquidObject may not exist in older clients
			}

			try {
				const lm = new WDCReader('DBFilesClient/LiquidMaterial.db2');
				await lm.parse();
				lm.preload();
				this._liquid_material_db = lm;
			} catch {
				// LiquidMaterial may not exist in older clients
			}

			// LiquidTypeXTexture maps LiquidTypeID → FileDataID
			this._liquid_type_textures = new Map();
			try {
				const ltxt = new WDCReader('DBFilesClient/LiquidTypeXTexture.db2');
				await ltxt.parse();
				ltxt.preload();

				for (const [, row] of ltxt.getAllRows()) {
					const type_id = row.LiquidTypeID;
					if (!type_id)
						continue;

					if (!this._liquid_type_textures.has(type_id))
						this._liquid_type_textures.set(type_id, []);

					this._liquid_type_textures.get(type_id).push({
						file_data_id: row.FileDataID,
						order: row.OrderIndex ?? 0,
						type: row.Type ?? 0
					});
				}

				// sort each entry list by order index
				for (const entries of this._liquid_type_textures.values())
					entries.sort((a, b) => a.order - b.order);

				log.write('LiquidTypeXTexture loaded: %d liquid types mapped', this._liquid_type_textures.size);
			} catch {
				// LiquidTypeXTexture may not exist in older clients
			}

			this._db_loaded = true;
			this._liquid_type_cache.clear();
			log.write('Liquid DB2 tables loaded');
		} catch (e) {
			this._db_failed = true;
			log.write('Failed to load liquid DB2 tables: %s', e.message);
		}
		this._db_loading = false;
	}

	_get_liquid_info(liquid_type, liquid_object) {
		const cache_key = liquid_type + '_' + liquid_object;
		if (this._liquid_type_cache.has(cache_key))
			return this._liquid_type_cache.get(cache_key);

		const info = {
			material_id: 1,
			color: LIQUID_COLORS.water,
			flags: 0,
			float0: 1.0,
			float1: 0.0,
			texture_id: 0,
			generate_uv_from_pos: true
		};

		let resolved_type = liquid_type;

		// resolve via LiquidObject if >= 42
		if (liquid_object >= 42 && this._liquid_object_db) {
			const lo_row = this._liquid_object_db.getRow(liquid_object);
			if (lo_row)
				resolved_type = lo_row.LiquidTypeID ?? resolved_type;
		}

		const lt_row = this._liquid_type_db?.getRow(resolved_type);

		// the basic types repeat in the order of the categories, starting with 1
		const category = LIQUID_CATEGORIES[lt_row?.SoundBank ?? ((resolved_type - 1) & 3)];
		if (category)
			info.color = LIQUID_COLORS[category];

		if (lt_row) {
			info.material_id = lt_row.MaterialID ?? 1;
			info.flags = lt_row.Flags ?? 0;

			// animation floats
			const floats = lt_row.Float;
			if (floats) {
				info.float0 = floats[0] ?? 1.0;
				info.float1 = floats[1] ?? 0.0;
			}

			// packed ARGB, only a few such as fog on the ground have their own
			const color = lt_row.Color?.[0] ?? 0;
			if (color !== 0)
				info.color = new Float32Array([((color >> 16) & 0xFF) / 255, ((color >> 8) & 0xFF) / 255, (color & 0xFF) / 255]);

			// texture resolution: prefer LiquidTypeXTexture, fall back to string paths
			const ltxt_entries = this._liquid_type_textures?.get(resolved_type);
			if (ltxt_entries && ltxt_entries.length > 0) {
				info.texture_id = ltxt_entries[0].file_data_id;
			} else {
				const tex_paths = lt_row.Texture;
				if (tex_paths && tex_paths[0]) {
					// replace %d frame placeholder with 0 for first frame
					const tex_path = tex_paths[0].replace(/\\/g, '/').replace(/%d/g, '0').toLowerCase();
					if (tex_path.length > 0) {
						const fid = listfile.getByFilename(tex_path);
						if (fid)
							info.texture_id = fid;
						else
							info.texture_path = tex_path;
					}
				}
			}
		}

		// determine UV generation mode
		const mat_id = info.material_id;
		if (MATERIAL_MAGMA.includes(mat_id)) {
			info.generate_uv_from_pos = false;
		} else if (liquid_type === 2 || liquid_type === 14) {
			info.generate_uv_from_pos = true;
		} else if (liquid_object < 42 && mat_id === 1) {
			info.generate_uv_from_pos = true;
		} else {
			info.generate_uv_from_pos = true;
		}

		this._liquid_type_cache.set(cache_key, info);
		return info;
	}

	on_tile_loaded(key, liquid_chunks, chunk_positions) {
		if (liquid_chunks && !this._disposed)
			this._waiting_tiles.set(key, { liquid_chunks, chunk_positions });
	}

	_build_waiting_tile() {
		// what kind of liquid it is, and with it the texture, color and UVs, comes from the tables
		if (!this._db_loaded && !this._db_failed)
			return;

		// only one for each frame, since large ones can take a while
		for (const [key, { liquid_chunks, chunk_positions }] of this._waiting_tiles) {
			this._waiting_tiles.delete(key);
			this._build_tile(key, liquid_chunks, chunk_positions);
			break;
		}
	}

	_build_tile(key, liquid_chunks, chunk_positions) {
		const instances = [];

		for (let i = 0; i < 256; i++) {
			const chunk = liquid_chunks[i];
			if (!chunk?.instances)
				continue;

			const pos = chunk_positions[i];
			if (!pos)
				continue;

			for (const inst of chunk.instances) {
				if (!inst)
					continue;

				const geo = this._build_liquid_geometry(inst, pos);
				if (!geo)
					continue;

				const info = this._get_liquid_info(inst.liquidType, inst.liquidObject);
				instances.push({ info, geo });

				// queue texture load
				const tex_key = info.texture_id || info.texture_path;
				if (tex_key && !this._texture_cache.has(tex_key) && !this._texture_loading.has(tex_key))
					this._texture_load_queue.push({ key: tex_key, id: info.texture_id, path: info.texture_path });
			}
		}

		if (instances.length === 0)
			return;

		// sort by info reference to minimize uniform changes during render
		const info_order = new Map();
		let next_order = 0;
		for (const inst of instances) {
			if (!info_order.has(inst.info))
				info_order.set(inst.info, next_order++);
		}
		instances.sort((a, b) => info_order.get(a.info) - info_order.get(b.info));

		// build flat bounds array and tile-level AABB
		const count = instances.length;
		const bounds = new Float32Array(count * 6);
		const tile_min = new Float32Array([Infinity, Infinity, Infinity]);
		const tile_max = new Float32Array([-Infinity, -Infinity, -Infinity]);

		for (let i = 0; i < count; i++) {
			const { bounds_min, bounds_max } = instances[i].geo;
			const bo = i * 6;
			bounds[bo] = bounds_min[0];
			bounds[bo + 1] = bounds_min[1];
			bounds[bo + 2] = bounds_min[2];
			bounds[bo + 3] = bounds_max[0];
			bounds[bo + 4] = bounds_max[1];
			bounds[bo + 5] = bounds_max[2];

			for (let j = 0; j < 3; j++) {
				if (bounds_min[j] < tile_min[j])
					tile_min[j] = bounds_min[j];
				if (bounds_max[j] > tile_max[j])
					tile_max[j] = bounds_max[j];
			}
		}

		this._tile_data.set(key, { batches: this._create_batches(instances), instance_count: count, bounds, box: [...tile_min, ...tile_max] });
	}

	/**
	 * put liquids of the same kind into one buffer. most have only a few triangles, so with a draw
	 * call for each, preparing thousands of them takes far longer than drawing them.
	 * @param {Array<{ info: object, geo: object }>} instances - sorted by info
	 * @returns {Array<{ vao: VertexArray, info: object, first: number, offsets: Uint32Array }>} with
	 * the index of the first instance, and where the indices of each of them start and the last ends
	 */
	_create_batches(instances) {
		const batches = [];

		for (let first = 0; first < instances.length;) {
			const { info } = instances[first];
			const offsets = [0];
			let vertex_bytes = 0;
			let end = first;

			for (; end < instances.length && instances[end].info === info; end++) {
				const { vertex_data, index_count } = instances[end].geo;
				if (end > first && vertex_bytes + vertex_data.byteLength > MAX_BATCH_VERTICES * LIQUID_VERTEX_STRIDE)
					break;

				vertex_bytes += vertex_data.byteLength;
				offsets.push(offsets.at(-1) + index_count);
			}

			const vertex_data = new Uint8Array(vertex_bytes);
			const index_data = new Uint16Array(offsets.at(-1));
			let vertex_ofs = 0;

			for (let i = first; i < end; i++) {
				const { geo } = instances[i];
				const first_vertex = vertex_ofs / LIQUID_VERTEX_STRIDE;
				const index_ofs = offsets[i - first];

				for (let j = 0; j < geo.index_count; j++)
					index_data[index_ofs + j] = geo.index_data[j] + first_vertex;

				vertex_data.set(new Uint8Array(geo.vertex_data), vertex_ofs);
				vertex_ofs += geo.vertex_data.byteLength;
			}

			batches.push({ vao: this._upload_liquid_vao({ vertex_data, index_data }), info, first, offsets: Uint32Array.from(offsets) });
			first = end;
		}

		return batches;
	}

	on_tile_unloaded(key) {
		this._waiting_tiles.delete(key);

		const data = this._tile_data.get(key);
		if (!data)
			return;

		for (const batch of data.batches)
			batch.vao.dispose();

		this._tile_data.delete(key);
	}

	_build_liquid_geometry(inst, chunk_pos) {
		const width = inst.width;
		const height = inst.height;
		if (width === 0 || height === 0)
			return null;

		const vert_w = width + 1;
		const vert_h = height + 1;
		const vert_count = vert_w * vert_h;

		const heights = inst.vertexData?.height;
		if (!heights || heights.length < vert_count)
			return null;

		const info = this._get_liquid_info(inst.liquidType, inst.liquidObject);
		const has_uv = !info.generate_uv_from_pos && inst.vertexData?.uv;
		const has_depth = !!inst.vertexData?.depth;

		const vertex_data = new ArrayBuffer(vert_count * LIQUID_VERTEX_STRIDE);
		const view = new DataView(vertex_data);

		// chunk base position (same coord system as terrain)
		const cx = chunk_pos[0];
		const cy = chunk_pos[1];
		const cz = chunk_pos[2];

		let min_x = Infinity, min_y = Infinity, min_z = Infinity;
		let max_x = -Infinity, max_y = -Infinity, max_z = -Infinity;

		for (let row = 0; row < vert_h; row++) {
			for (let col = 0; col < vert_w; col++) {
				const idx = row * vert_w + col;
				const offset = idx * LIQUID_VERTEX_STRIDE;

				// position: same transform as terrain vertices
				const vx = cy - ((col + inst.xOffset) * UNIT_SIZE);
				const vy = heights[idx];
				const vz = cx - ((row + inst.yOffset) * UNIT_SIZE);

				view.setFloat32(offset, vx, true);
				view.setFloat32(offset + 4, vy, true);
				view.setFloat32(offset + 8, vz, true);

				if (vx < min_x) min_x = vx;
				if (vy < min_y) min_y = vy;
				if (vz < min_z) min_z = vz;
				if (vx > max_x) max_x = vx;
				if (vy > max_y) max_y = vy;
				if (vz > max_z) max_z = vz;

				// UV
				let u, v;
				if (has_uv && inst.vertexData.uv[idx]) {
					u = inst.vertexData.uv[idx].x * 3.0 / 256.0;
					v = inst.vertexData.uv[idx].y * 3.0 / 256.0;
				} else {
					u = vx * 0.06;
					v = vz * 0.06;
				}

				view.setFloat32(offset + 12, u, true);
				view.setFloat32(offset + 16, v, true);

				// depth
				const depth = has_depth ? (inst.vertexData.depth[idx] / 255) : 1.0;
				view.setFloat32(offset + 20, depth, true);
			}
		}

		const bounds_min = new Float32Array([min_x, min_y, min_z]);
		const bounds_max = new Float32Array([max_x, max_y, max_z]);

		// build index buffer using existence bitmap
		const max_quads = width * height;
		const indices = [];

		for (let row = 0; row < height; row++) {
			for (let col = 0; col < width; col++) {
				const quad_idx = row * width + col;

				// check bitmap
				if (inst.bitmap && inst.bitmap.length > 0) {
					const byte_idx = quad_idx >> 3;
					const bit_idx = quad_idx & 7;
					if (byte_idx < inst.bitmap.length && !(inst.bitmap[byte_idx] & (1 << bit_idx)))
						continue;
				}

				const tl = row * vert_w + col;
				const tr = tl + 1;
				const bl = (row + 1) * vert_w + col;
				const br = bl + 1;

				indices.push(tl, tr, bl);
				indices.push(tr, br, bl);
			}
		}

		if (indices.length === 0)
			return null;

		return {
			vertex_data,
			index_data: new Uint16Array(indices),
			index_count: indices.length,
			bounds_min,
			bounds_max
		};
	}

	_upload_liquid_vao(geo) {
		const gl = this.gl;
		const vao = new VertexArray(this.ctx);
		vao.bind();

		vao.set_vertex_buffer(geo.vertex_data);

		// pos(3f) at 0, uv(2f) at 12, depth(1f) at 20, stride 24
		gl.enableVertexAttribArray(0);
		gl.vertexAttribPointer(0, 3, gl.FLOAT, false, LIQUID_VERTEX_STRIDE, 0);
		gl.enableVertexAttribArray(1);
		gl.vertexAttribPointer(1, 2, gl.FLOAT, false, LIQUID_VERTEX_STRIDE, 12);
		gl.enableVertexAttribArray(2);
		gl.vertexAttribPointer(2, 1, gl.FLOAT, false, LIQUID_VERTEX_STRIDE, 20);

		vao.set_index_buffer(geo.index_data);

		return vao;
	}

	update() {
		if (this._disposed || !this.enabled)
			return;

		this._build_waiting_tile();
		this._pump_texture_queue();
	}

	_pump_texture_queue() {
		while (this._texture_loading.size < MAX_TEXTURE_LOADS && this._texture_load_queue.length > 0) {
			const entry = this._texture_load_queue.shift();
			if (this._texture_cache.has(entry.key) || this._texture_loading.has(entry.key))
				continue;

			this._start_texture_load(entry);
		}
	}

	async _start_texture_load(entry) {
		this._texture_loading.add(entry.key);

		try {
			let data;
			if (entry.id > 0)
				data = await this._casc.getFile(entry.id);
			else if (entry.path)
				data = await this._casc.getFileByName(entry.path);

			if (this._disposed || !data) {
				this._texture_loading.delete(entry.key);
				return;
			}

			const blp = new BLPFile(data);
			const gl_tex = new GLTexture(this.ctx);
			gl_tex.set_blp(blp, { flags: 0x3 }); // REPEAT both axes
			this._texture_cache.set(entry.key, gl_tex);
		} catch (e) {
			log.write('Failed to load liquid texture %s: %s', entry.key, e.message);
		}

		this._texture_loading.delete(entry.key);
	}

	render(view, proj, scene_params) {
		if (!this.enabled || this._tile_data.size === 0)
			return 0;

		const gl = this.gl;
		const ctx = this.ctx;
		const shader = this.shader;

		if (!shader.is_valid())
			return 0;

		shader.use();
		shader.set_uniform_mat4('u_view', false, view);
		shader.set_uniform_mat4('u_projection', false, proj);
		shader.set_uniform_1i('u_texture', 0);

		const time = performance.now() - this._start_time;
		shader.set_uniform_1f('u_time', time);

		set_liquid_uniforms(shader, scene_params);

		// alpha blending
		ctx.set_blend(true);
		ctx.set_blend_func_separate(
			gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA,
			gl.ONE, gl.ONE_MINUS_SRC_ALPHA
		);
		ctx.set_depth_test(true);
		ctx.set_depth_write(true);
		ctx.set_cull_face(false);

		const planes = get_frustum_planes(this._frustum_planes, view, proj);

		let drawn = 0;
		let last_info = null;

		for (const tile of this._tile_data.values()) {
			if (!is_box_visible(planes, tile.box))
				continue;

			for (const batch of tile.batches) {
				const ranges = this._get_visible_ranges(planes, tile.bounds, batch);
				if (ranges.length === 0)
					continue;

				if (batch.info !== last_info) {
					last_info = batch.info;
					shader.set_uniform_1i('u_material_id', last_info.material_id);
					shader.set_uniform_1i('u_liquid_flags', last_info.flags);
					shader.set_uniform_3fv('u_liquid_color', last_info.color);
					shader.set_uniform_1f('u_float0', last_info.float0);
					shader.set_uniform_1f('u_float1', last_info.float1);

					const tex_key = last_info.texture_id || last_info.texture_path;
					const tex = tex_key
						? (this._texture_cache.get(tex_key) ?? this._default_texture)
						: this._default_texture;

					tex.bind(0);
				}

				batch.vao.bind();

				for (const { start, end, count } of ranges) {
					gl.drawElements(gl.TRIANGLES, end - start, gl.UNSIGNED_SHORT, start * 2);
					drawn += count;
				}
			}
		}

		// reset state
		ctx.set_blend(false);
		ctx.set_depth_write(true);

		return drawn;
	}

	/**
	 * get the parts of a batch which are in view, with those next to each other as one.
	 * @param {Float32Array} planes
	 * @param {Float32Array} bounds - of all instances of the tile
	 * @param {object} batch
	 * @returns {Array<{ start: number, end: number, count: number }>} in indices, and how many instances it has
	 */
	_get_visible_ranges(planes, bounds, { first, offsets }) {
		const ranges = [];
		let range = null;

		for (let i = 0; i < offsets.length - 1; i++) {
			if (!is_box_visible(planes, bounds, (first + i) * 6)) {
				range = null;
				continue;
			}

			if (range === null) {
				range = { start: offsets[i], end: 0, count: 0 };
				ranges.push(range);
			}

			range.end = offsets[i + 1];
			range.count++;
		}

		return ranges;
	}

	set_enabled(val) {
		this.enabled = val;
	}

	dispose() {
		this._disposed = true;
		this._waiting_tiles.clear();
		this._texture_load_queue.length = 0;
		this._texture_loading.clear();

		for (const tile of this._tile_data.values()) {
			for (const batch of tile.batches)
				batch.vao.dispose();
		}
		this._tile_data.clear();

		for (const tex of this._texture_cache.values())
			tex.dispose();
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

module.exports = LiquidRenderer;
