/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>
	License: MIT

	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
*/

const constants = require('../constants');
const VertexArray = require('../3D/gl/VertexArray');
const GLTexture = require('../3D/gl/GLTexture');
const WMOLoader = require('../3D/loaders/WMOLoader');
const WMOShaderMapper = require('../3D/WMOShaderMapper');
const { get_light_colors, get_blend_colors } = require('../3D/WMOVertexColors');
const ADTLoader = require('../3D/loaders/ADTLoader');
const listfile = require('../casc/listfile');
const log = require('../log');
const { mat4_multiply, get_placement_matrix } = require('../3D/Transforms');
const MapObjectRenderer = require('./MapObjectRenderer');
const { is_transparent } = require('./m2-model');
const { set_scene_uniforms } = require('./scene-uniforms');
const { get_frustum_planes, get_local_planes, is_box_visible, get_vertex_box } = require('./culling');

const MAP_COORD_BASE = constants.GAME.MAP_COORD_BASE;
const MAX_WMO_CONCURRENT = 2;
const MAX_GROUP_CONCURRENT = 8;
const CAMERA_DIRTY_THRESHOLD_SQ = 33.33 * 33.33;
const WMO_GROUP_INTERIOR = 0x2000;
const MAX_PORTAL_DEPTH = 8;
const PORTAL_SIDE_EPSILON = 1.5;

// pos(3f) + normal(3f) + uv1(2f) + uv2(2f) + uv3(2f) + uv4(2f) + color1(4ub) + color2(4ub) + color3(4ub) = 68 bytes
const WMO_VERTEX_STRIDE = 68;

const BBOX_COLOR = new Float32Array([1, 0.8, 0]);

const MOGP_EXTERIOR = 0x8;
const MOGP_EXTERIOR_LIT = 0x40;
const MOHD_SKIP_BASE_COLOR = 0x02;
const MOHD_LIGHTEN_INTERIORS = 0x08;

/**
 * preprocess MOCV vertex colors to match the WoW client pipeline.
 * subtracts WMO header ambient, applies alpha-weighted scaling, divides by 2.
 * sets alpha channel for interior/exterior blending.
 * colors is a Uint8Array in BGRA layout, modified in-place.
 */
function fix_color_vertex_alpha(colors, amb_color, wmo_flags, group_flags, trans_batch_count, batches) {
	if (!colors)
		return;

	const vert_count = colors.length / 4;

	let begin_second = 0;
	if (trans_batch_count > 0 && batches && batches.length >= trans_batch_count)
		begin_second = batches[trans_batch_count - 1].lastVertex + 1;

	const uses_exterior = !!(group_flags & (MOGP_EXTERIOR | MOGP_EXTERIOR_LIT));

	if (wmo_flags & MOHD_LIGHTEN_INTERIORS) {
		for (let i = begin_second; i < vert_count; i++)
			colors[i * 4 + 3] = uses_exterior ? 0xFF : 0x00;

		return;
	}

	let amb_r, amb_g, amb_b;
	if (wmo_flags & MOHD_SKIP_BASE_COLOR) {
		amb_r = 0;
		amb_g = 0;
		amb_b = 0;
	} else {
		amb_b = amb_color & 0xFF;
		amb_g = (amb_color >> 8) & 0xFF;
		amb_r = (amb_color >> 16) & 0xFF;
	}

	// transparent batch vertices [0, begin_second)
	for (let i = 0; i < begin_second; i++) {
		const c = i * 4;

		// subtract ambient in-place (uint8 wrapping matches reference)
		colors[c] -= amb_b;
		colors[c + 1] -= amb_g;
		colors[c + 2] -= amb_r;

		// read modified values + alpha
		const alpha = colors[c + 3] / 255.0;
		const r = colors[c + 2], g = colors[c + 1], b = colors[c];

		// (channel * (1 - alpha)) / 2
		colors[c + 2] = Math.max(0, Math.floor((r - alpha * r) / 2));
		colors[c + 1] = Math.max(0, Math.floor((g - alpha * g) / 2));
		colors[c] = Math.max(0, Math.floor((b - alpha * b) / 2));
	}

	// remaining batch vertices [begin_second, end)
	for (let i = begin_second; i < vert_count; i++) {
		const c = i * 4;
		const r = colors[c + 2], g = colors[c + 1], b = colors[c], a = colors[c + 3];

		// (channel * alpha / 64 + channel - ambChannel) / 2
		colors[c + 2] = Math.min(255, Math.max(0, Math.floor(((r * a) / 64 + r - amb_r) / 2)));
		colors[c + 1] = Math.min(255, Math.max(0, Math.floor(((g * a) / 64 + g - amb_g) / 2)));
		colors[c] = Math.min(255, Math.max(0, Math.floor(((b * a) / 64 + b - amb_b) / 2)));
		colors[c + 3] = uses_exterior ? 0xFF : 0x00;
	}
}

/**
 * build interleaved vertex data from a WMO group.
 * format: pos(3f) + normal(3f) + uv1(2f) + uv2(2f) + uv3(2f) + uv4(2f) + color1(4ub) + color2(4ub) + color3(4ub) = 68 bytes
 */
function build_group_geometry(group, amb_color, wmo_flags) {
	if (!group.vertices || !group.normals || !group.indices)
		return null;

	const vert_count = group.vertices.length / 3;
	if (vert_count === 0)
		return null;

	const vertex_data = new ArrayBuffer(vert_count * WMO_VERTEX_STRIDE);
	const view = new DataView(vertex_data);

	const uvs1 = group.uvs?.[0];
	const uvs2 = group.uvs?.[1];
	const uvs3 = group.uvs?.[2];
	const uvs4 = group.uvs?.[3];

	const colors1 = get_light_colors(group);
	const colors2 = get_blend_colors(group);
	const colors3 = group.colors2 ? group.colors2 : null;

	fix_color_vertex_alpha(colors1, amb_color, wmo_flags, group.flags ?? 0, group.numBatchesA ?? 0, group.renderBatches);

	for (let i = 0; i < vert_count; i++) {
		const offset = i * WMO_VERTEX_STRIDE;
		const v = i * 3;
		const uv = i * 2;
		const c = i * 4;

		// position
		view.setFloat32(offset, group.vertices[v], true);
		view.setFloat32(offset + 4, group.vertices[v + 1], true);
		view.setFloat32(offset + 8, group.vertices[v + 2], true);

		// normal
		view.setFloat32(offset + 12, group.normals[v], true);
		view.setFloat32(offset + 16, group.normals[v + 1], true);
		view.setFloat32(offset + 20, group.normals[v + 2], true);

		// uv1
		if (uvs1) {
			view.setFloat32(offset + 24, uvs1[uv], true);
			view.setFloat32(offset + 28, uvs1[uv + 1], true);
		}

		// uv2
		if (uvs2) {
			view.setFloat32(offset + 32, uvs2[uv], true);
			view.setFloat32(offset + 36, uvs2[uv + 1], true);
		}

		// uv3
		if (uvs3) {
			view.setFloat32(offset + 40, uvs3[uv], true);
			view.setFloat32(offset + 44, uvs3[uv + 1], true);
		}

		// uv4
		if (uvs4) {
			view.setFloat32(offset + 48, uvs4[uv], true);
			view.setFloat32(offset + 52, uvs4[uv + 1], true);
		}

		// color1 (BGRA in file → RGBA swizzle), which stays black without any as it is added to other light
		if (colors1) {
			view.setUint8(offset + 56, colors1[c + 2]);
			view.setUint8(offset + 57, colors1[c + 1]);
			view.setUint8(offset + 58, colors1[c]);
			view.setUint8(offset + 59, colors1[c + 3]);
		}

		// color2 (BGRA → RGBA)
		if (colors2) {
			view.setUint8(offset + 60, colors2[c + 2]);
			view.setUint8(offset + 61, colors2[c + 1]);
			view.setUint8(offset + 62, colors2[c]);
			view.setUint8(offset + 63, colors2[c + 3]);
		} else {
			view.setUint32(offset + 60, 0xFFFFFFFF);
		}

		// color3
		if (colors3) {
			view.setUint8(offset + 64, colors3[c]);
			view.setUint8(offset + 65, colors3[c + 1]);
			view.setUint8(offset + 66, colors3[c + 2]);
			view.setUint8(offset + 67, colors3[c + 3]);
		} else {
			view.setUint32(offset + 64, 0xFFFFFFFF);
		}
	}

	const index_data = new Uint16Array(group.indices);

	return { vertex_data, index_data, index_count: index_data.length };
}

/**
 * build draw call descriptors from a group's render batches.
 */
function build_group_draw_calls(group, materials, material_tex_keys) {
	if (!group.renderBatches || group.renderBatches.length === 0)
		return [];

	const draw_calls = [];

	for (const batch of group.renderBatches) {
		const mat_id = ((batch.flags & 2) === 2) ? batch.possibleBox2[2] : batch.materialID;
		const material = materials?.[mat_id];

		if (!material) {
			draw_calls.push({
				start: batch.firstFace,
				count: batch.numFaces,
				blend_mode: 0,
				vertex_shader: 0,
				pixel_shader: 0,
				flags: 0,
				tex_keys: [0, 0, 0, 0, 0, 0, 0, 0, 0]
			});
			continue;
		}

		const shader_info = WMOShaderMapper.WMOShaderMap[material.shader] ?? { VertexShader: 0, PixelShader: 0 };
		const tex_keys = material_tex_keys.get(mat_id) ?? [0, 0, 0, 0, 0, 0, 0, 0, 0];

		draw_calls.push({
			start: batch.firstFace,
			count: batch.numFaces,
			blend_mode: material.blendMode,
			vertex_shader: shader_info.VertexShader,
			pixel_shader: shader_info.PixelShader,
			flags: material.flags,
			tex_keys
		});
	}

	return draw_calls;
}

/**
 * collect textures from WMO materials.
 * returns material_tex_keys map and unique_textures map with file data IDs and wrap info, by key of the cache.
 */
function collect_wmo_textures(wmo) {
	const material_tex_keys = new Map();
	const unique_textures = new Map();
	const is_classic = !!wmo.textureNames;

	if (!wmo.materials)
		return { material_tex_keys, unique_textures };

	for (let i = 0; i < wmo.materials.length; i++) {
		const mat = wmo.materials[i];
		const shader_info = WMOShaderMapper.WMOShaderMap[mat.shader];

		// skip LOD materials
		if (shader_info && shader_info.PixelShader === 18)
			continue;

		let tex_ids;
		if (is_classic) {
			tex_ids = [
				listfile.getByFilename(wmo.textureNames[mat.texture1]) || 0,
				listfile.getByFilename(wmo.textureNames[mat.texture2]) || 0,
				listfile.getByFilename(wmo.textureNames[mat.texture3]) || 0,
				0, 0, 0, 0, 0, 0 // classic will never need more than 3 probably
			];
		} else {
			tex_ids = [mat.texture1, mat.texture2, mat.texture3];

			if(shader_info?.PixelShader == 19 || shader_info?.PixelShader == 20) {
				tex_ids[3] = mat.color3;
				tex_ids[4] = mat.flags3;
				tex_ids[5] = mat.runtimeData[0];

				if(shader_info.PixelShader == 20) {
					tex_ids[6] = mat.runtimeData[1];
					tex_ids[7] = mat.runtimeData[2];
					tex_ids[8] = mat.runtimeData[3];
				}
			}
		}

		// WMO wrap flags are inverted: 0x40=clamp_s, 0x80=clamp_t
		const wrap_s = !(mat.flags & 0x40);
		const wrap_t = !(mat.flags & 0x80);

		const tex_keys = tex_ids.map(fid => GLTexture.get_cache_key(fid, wrap_s, wrap_t));
		material_tex_keys.set(i, tex_keys);

		for (const [t, key] of tex_keys.entries()) {
			if (key > 0)
				unique_textures.set(key, { file_data_id: tex_ids[t], wrap_s, wrap_t });
		}
	}

	return { material_tex_keys, unique_textures };
}

/**
 * build doodad-local matrix from MODD quaternion placement.
 * swizzles position/quaternion from WoW [X,Y,Z] to viewer [X,Z,-Y].
 */
function compute_doodad_local_matrix(position, rotation, scale) {
	const px = position[0], py = position[2], pz = -position[1];
	const qx = rotation[0], qy = rotation[2], qz = -rotation[1], qw = rotation[3];
	const s = scale;

	const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
	const xx = qx * x2, xy = qx * y2, xz = qx * z2;
	const yy = qy * y2, yz = qy * z2, zz = qz * z2;
	const wx = qw * x2, wy = qw * y2, wz = qw * z2;

	const mat = new Float32Array(16);
	mat[0]  = (1 - (yy + zz)) * s;
	mat[1]  = (xy + wz) * s;
	mat[2]  = (xz - wy) * s;
	mat[4]  = (xy - wz) * s;
	mat[5]  = (1 - (xx + zz)) * s;
	mat[6]  = (yz + wx) * s;
	mat[8]  = (xz + wy) * s;
	mat[9]  = (yz - wx) * s;
	mat[10] = (1 - (xx + yy)) * s;
	mat[12] = px;
	mat[13] = py;
	mat[14] = pz;
	mat[15] = 1;

	return mat;
}

/**
 * generate M2 doodad placements for the given active set indices.
 * returns array of { file_data_id, matrix, world_pos }.
 */
function generate_doodad_placements(doodad_data, active_sets, wmo_matrix) {
	const results = [];
	const { sets, doodads, file_data_ids, doodad_names } = doodad_data;
	const combined = new Float32Array(16);

	for (const set_idx of active_sets) {
		if (set_idx >= sets.length)
			continue;

		const set = sets[set_idx];
		for (let i = 0; i < set.doodadCount; i++) {
			const doodad = doodads[set.firstInstanceIndex + i];
			if (!doodad)
				continue;

			let file_data_id = 0;
			if (file_data_ids)
				file_data_id = file_data_ids[doodad.offset];
			else if (doodad_names)
				file_data_id = listfile.getByFilename(doodad_names[doodad.offset]) || 0;

			if (file_data_id <= 0)
				continue;

			const local_mat = compute_doodad_local_matrix(doodad.position, doodad.rotation, doodad.scale);
			mat4_multiply(combined, wmo_matrix, local_mat);

			const matrix = new Float32Array(combined);
			const world_pos = new Float32Array([matrix[12], matrix[13], matrix[14]]);

			results.push({ file_data_id, matrix, world_pos });
		}
	}

	return results;
}

/**
 * extract and swizzle portal data from a loaded WMO root.
 * swizzles planes from WoW [a,b,c,d] to viewer [a,c,-b,d].
 */
function extract_portal_data(wmo) {
	if (!wmo.portalInfo || wmo.portalInfo.length === 0 || !wmo.mopr)
		return null;

	const portals = new Array(wmo.portalInfo.length);
	for (let i = 0; i < wmo.portalInfo.length; i++) {
		const p = wmo.portalInfo[i].plane;
		portals[i] = new Float32Array([p[0], p[2], -p[1], p[3]]);
	}

	return { portals, refs: wmo.mopr };
}

/**
 * transform a world-space point into WMO local space via inverse model matrix.
 */
function transform_point_to_local(world_pos, model_matrix) {
	const m = model_matrix;
	const m00 = m[0], m01 = m[4], m02 = m[8],  tx = m[12];
	const m10 = m[1], m11 = m[5], m12 = m[9],  ty = m[13];
	const m20 = m[2], m21 = m[6], m22 = m[10], tz = m[14];

	const c00 = m11 * m22 - m12 * m21;
	const c01 = m12 * m20 - m10 * m22;
	const c02 = m10 * m21 - m11 * m20;
	const c10 = m02 * m21 - m01 * m22;
	const c11 = m00 * m22 - m02 * m20;
	const c12 = m01 * m20 - m00 * m21;
	const c20 = m01 * m12 - m02 * m11;
	const c21 = m02 * m10 - m00 * m12;
	const c22 = m00 * m11 - m01 * m10;

	const det = m00 * c00 + m01 * c01 + m02 * c02;
	if (Math.abs(det) < 1e-12)
		return null;

	const inv = 1.0 / det;
	const ox = world_pos[0] - tx;
	const oy = world_pos[1] - ty;
	const oz = world_pos[2] - tz;

	return new Float32Array([
		(c00 * ox + c10 * oy + c20 * oz) * inv,
		(c01 * ox + c11 * oy + c21 * oz) * inv,
		(c02 * ox + c12 * oy + c22 * oz) * inv
	]);
}

/**
 * determine which WMO group the camera is inside.
 * uses AABB containment + portal plane side tests.
 * prefers interior groups over exterior.
 */
function find_camera_group(cam, portal_data) {
	const { portals, refs, group_info } = portal_data;
	const cx = cam[0], cy = cam[1], cz = cam[2];

	let best = -1;
	let best_interior = false;

	for (let i = 0; i < group_info.length; i++) {
		const gi = group_info[i];
		if (!gi.bb_min || !gi.bb_max)
			continue;

		if (cx < gi.bb_min[0] || cx > gi.bb_max[0])
			continue;
		if (cy < gi.bb_min[1] || cy > gi.bb_max[1])
			continue;
		if (cz < gi.bb_min[2] || cz > gi.bb_max[2])
			continue;

		// verify camera is on correct side of all group portals
		let inside = true;
		for (let j = 0; j < gi.num_portals; j++) {
			const ref = refs[gi.ofs_portals + j];
			if (!ref)
				continue;

			const plane = portals[ref.portalIndex];
			if (!plane)
				continue;

			const dot = plane[0] * cx + plane[1] * cy + plane[2] * cz + plane[3];
			const correct = ref.side < 0 ? dot <= 0 : dot >= 0;

			if (!correct && Math.abs(dot) > 0.01) {
				inside = false;
				break;
			}
		}

		if (!inside)
			continue;

		const is_interior = !!(gi.flags & WMO_GROUP_INTERIOR);
		if (is_interior || !best_interior) {
			best = i;
			best_interior = is_interior;
		}
	}

	return best;
}

/**
 * compute visible WMO group set via portal traversal.
 * returns Set<groupIndex> or null if all groups are visible.
 */
function compute_visible_groups(cam, portal_data) {
	const { portals, refs, group_info } = portal_data;
	if (!portals || portals.length === 0)
		return null;

	const visible = new Set();
	const visited = new Uint8Array(portals.length);
	const cam_group = find_camera_group(cam, portal_data);

	if (cam_group >= 0 && (group_info[cam_group].flags & WMO_GROUP_INTERIOR)) {
		visible.add(cam_group);
		traverse_portals(cam_group, cam, portal_data, visible, visited, 0);
	} else {
		// camera outside or in exterior group — all non-interior groups visible
		for (let i = 0; i < group_info.length; i++) {
			if (!(group_info[i].flags & WMO_GROUP_INTERIOR))
				visible.add(i);
		}

		for (let i = 0; i < group_info.length; i++) {
			if (!(group_info[i].flags & WMO_GROUP_INTERIOR))
				traverse_portals(i, cam, portal_data, visible, visited, 0);
		}
	}

	return visible;
}

function traverse_portals(group_idx, cam, portal_data, visible, visited, depth) {
	if (depth >= MAX_PORTAL_DEPTH)
		return;

	const { portals, refs, group_info } = portal_data;
	const gi = group_info[group_idx];
	if (!gi)
		return;

	const cx = cam[0], cy = cam[1], cz = cam[2];

	for (let i = 0; i < gi.num_portals; i++) {
		const ref = refs[gi.ofs_portals + i];
		if (!ref)
			continue;

		const portal_idx = ref.portalIndex;
		if (portal_idx >= portals.length || visited[portal_idx])
			continue;

		const plane = portals[portal_idx];
		const dot = plane[0] * cx + plane[1] * cy + plane[2] * cz + plane[3];
		const correct_side = ref.side < 0 ? dot <= 0 : dot >= 0;

		if (!correct_side && Math.abs(dot) > PORTAL_SIDE_EPSILON)
			continue;

		visited[portal_idx] = 1;

		const dest = ref.groupIndex;
		if (dest >= group_info.length)
			continue;

		if (group_info[dest].flags & WMO_GROUP_INTERIOR) {
			visible.add(dest);
			traverse_portals(dest, cam, portal_data, visible, visited, depth + 1);
		} else {
			// entering exterior from interior — add all non-interior groups
			for (let j = 0; j < group_info.length; j++) {
				if (!(group_info[j].flags & WMO_GROUP_INTERIOR))
					visible.add(j);
			}
		}
	}
}

/**
 * collect the textures which are used by any group. materials can have others.
 */
function get_used_textures(group_data) {
	const tex_keys = new Set();
	for (const { draw_calls } of group_data) {
		for (const dc of draw_calls) {
			for (const key of dc.tex_keys) {
				if (key > 0)
					tex_keys.add(key);
			}
		}
	}

	return tex_keys;
}

class WMORenderer extends MapObjectRenderer {
	constructor(gl_context) {
		super(gl_context, {
			shader: 'mpv_wmo',
			render_distance: 5000,
			max_obj0_loads: 2,
			selection_color: BBOX_COLOR
		});

		this._wmo_load_queue = [];
		this._wmo_loading = new Set();

		this._global_file_data_id = 0;
		this._global_enabled = false;

		this._m2_renderer = null;
		this._doodads_enabled = false;

		this._culled_dirty = false;
		this._local_planes = new Float32Array(24);
	}

	get model_count() {
		let count = 0;
		for (const entry of this._model_cache.values()) {
			if (entry.groups)
				count++;
		}
		return count;
	}

	get instance_count() {
		let count = 0;
		for (const entry of this._model_cache.values())
			count += entry.culled_count;
		return count;
	}

	get loading_count() {
		return this._obj0_load_queue.length + this._obj0_loading.size
			+ this._wmo_load_queue.length + this._wmo_loading.size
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

			// remove doodad instances from M2Renderer
			if (this._m2_renderer) {
				for (const id of model_ids)
					this._m2_renderer.remove_instances('wmo_dd:' + key + ':' + id);
			}

			for (const id of model_ids) {
				const entry = this._model_cache.get(id);
				if (!entry)
					continue;

				entry.tile_placements.delete(key);
				entry.ref_count--;

				if (entry.ref_count <= 0)
					this._dispose_model(id);
			}

			this._release_placements(data.placements);
			this._culled_dirty = true;
		}

		this._tile_data.delete(key);
	}

	load_global_wmo(file_data_id, placement) {
		if (!file_data_id || file_data_id <= 0)
			return;

		const scale = placement.scale || 1024;
		const matrix = get_placement_matrix(placement.position, placement.rotation, scale);
		const world_pos = new Float32Array([
			MAP_COORD_BASE - placement.position[0],
			placement.position[1],
			MAP_COORD_BASE - placement.position[2]
		]);

		this._global_file_data_id = file_data_id;

		let entry = this._model_cache.get(file_data_id);
		if (!entry) {
			entry = {
				groups: null,
				bounding_box: null,
				texture_keys: null,
				doodad_data: null,
				portal_data: null,
				ref_count: 0,
				tile_placements: new Map(),
				culled_instances: [],
				culled_count: 0,
				queued: false
			};
			this._model_cache.set(file_data_id, entry);
		}

		entry.ref_count++;
		entry.tile_placements.set('__global__', [{
			file_data_id, matrix, world_pos, is_global: true,
			doodad_sets: [placement.doodadSetIndex || 0]
		}]);

		if (!entry.groups && !entry.queued && !this._wmo_loading.has(file_data_id)) {
			entry.queued = true;
			this._wmo_load_queue.push(file_data_id);
		}

		this._culled_dirty = true;
	}

	set_global_enabled(val) {
		if (this._global_enabled === val)
			return;

		this._global_enabled = val;
		this._culled_dirty = true;
	}

	update(camera_pos) {
		if (this._disposed)
			return;

		this._process_uploads();

		if (this.enabled) {
			this._pump_obj0_queue();
			this._pump_wmo_queue();
		} else if (this._global_enabled) {
			this._pump_wmo_queue();
		}

		const dx = camera_pos[0] - this._last_cam[0];
		const dy = camera_pos[1] - this._last_cam[1];
		const dz = camera_pos[2] - this._last_cam[2];

		if (dx * dx + dy * dy + dz * dz > CAMERA_DIRTY_THRESHOLD_SQ) {
			this._culled_dirty = true;
			this._last_cam.set(camera_pos);

			if (this.enabled)
				this._queue_in_range_models();
		}

		if (this._culled_dirty)
			this._rebuild_culled_lists(camera_pos);
	}

	/**
	 * draw either the opaque or the transparent parts of all buildings, the opaque ones are first.
	 * @returns {number} count of buildings of which anything was drawn
	 */
	render(view, proj, scene_params, transparent) {
		if (!this.enabled && !this._global_enabled)
			return 0;

		const gl = this.gl;
		const ctx = this.ctx;
		const shader = this.shader;

		shader.use();
		shader.set_uniform_mat4('u_view', false, view);
		shader.set_uniform_mat4('u_projection', false, proj);

		for(let i = 0; i < 9; i++) {
			shader.set_uniform_1i('u_texture' + (i + 1), i);
		}

		set_scene_uniforms(shader, scene_params);

		ctx.set_depth_test(true);
		ctx.set_depth_write(true);
		ctx.set_cull_face(false);
		ctx.set_blend(false);

		const planes = get_frustum_planes(this._frustum_planes, view, proj);
		const local_planes = this._local_planes;
		let drawn = 0;

		for (const entry of this._model_cache.values()) {
			if (!entry.groups || entry.culled_count === 0)
				continue;

			for (const inst of entry.culled_instances) {
				get_local_planes(local_planes, planes, inst.matrix);
				let is_visible = false;

				for (const group of entry.groups) {
					const draw_calls = transparent ? group.transparent_calls : group.opaque_calls;
					if (draw_calls.length === 0)
						continue;

					if (inst.visible_groups && !inst.visible_groups.has(group.group_index))
						continue;

					if (!is_box_visible(local_planes, group.box))
						continue;

					if (!is_visible) {
						shader.set_uniform_mat4('u_model', false, inst.matrix);
						is_visible = true;
						drawn++;
					}

					group.vao.bind();

					for (const dc of draw_calls) {
						shader.set_uniform_1i('u_vertex_shader', dc.vertex_shader);
						shader.set_uniform_1i('u_pixel_shader', dc.pixel_shader);
						shader.set_uniform_1i('u_blend_mode', dc.blend_mode);
						shader.set_uniform_1i('u_apply_lighting', (dc.flags & 0x01) ? 0 : 1);

						ctx.apply_blend_mode(dc.blend_mode);

						for (let t = 0; t < dc.tex_keys.length; t++) {
							const key = dc.tex_keys[t];
							const cached = key > 0 ? this._texture_cache.get(key) : null;
							const tex = cached?.texture ?? this._default_texture;
							tex.bind(t);
						}

						gl.drawElements(gl.TRIANGLES, dc.count, gl.UNSIGNED_SHORT, dc.start * 2);
					}
				}
			}
		}

		// reset state after transparent batches
		ctx.set_blend(false);
		ctx.set_depth_write(true);
		ctx.set_cull_face(false);

		return drawn;
	}

	set_render_distance(value) {
		if (this.render_distance === value)
			return;

		this.render_distance = value;
		this._culled_dirty = true;

		if (this.enabled)
			this._queue_in_range_models();
	}

	set_enabled(val) {
		if (this.enabled === val)
			return;

		this.enabled = val;
		this._culled_dirty = true;

		if (val) {
			for (const [key, data] of this._tile_data) {
				if (!data.loaded && !this._obj0_loading.has(key))
					this._obj0_load_queue.push(key);
			}

			this._queue_in_range_models();
		}
	}

	set_m2_renderer(renderer) {
		this._m2_renderer = renderer;
	}

	set_doodads_enabled(val) {
		if (this._doodads_enabled === val)
			return;

		this._doodads_enabled = val;

		if (!this._m2_renderer)
			return;

		if (val) {
			for (const [wmo_id, entry] of this._model_cache) {
				if (!entry.doodad_data)
					continue;

				for (const tile_key of entry.tile_placements.keys())
					this._register_doodad_instances(wmo_id, tile_key);
			}
		} else {
			this._remove_all_doodad_instances();
		}
	}

	_register_doodad_instances(wmo_id, tile_key) {
		if (!this._m2_renderer || !this._doodads_enabled)
			return;

		const entry = this._model_cache.get(wmo_id);
		if (!entry?.doodad_data)
			return;

		const instances = entry.tile_placements.get(tile_key);
		if (!instances)
			return;

		const all_doodads = [];

		for (const placement of instances) {
			// kept for the other tiles that the building is in, see _share_placement()
			placement.doodads ??= generate_doodad_placements(entry.doodad_data, new Set([0, ...placement.doodad_sets]), placement.matrix);
			for (const d of placement.doodads)
				all_doodads.push(d);
		}

		if (all_doodads.length > 0) {
			const source_key = 'wmo_dd:' + tile_key + ':' + wmo_id;
			this._m2_renderer.add_instances(source_key, all_doodads);
		}
	}

	_remove_all_doodad_instances() {
		if (!this._m2_renderer)
			return;

		for (const [wmo_id, entry] of this._model_cache) {
			if (!entry.doodad_data)
				continue;

			for (const tile_key of entry.tile_placements.keys())
				this._m2_renderer.remove_instances('wmo_dd:' + tile_key + ':' + wmo_id);
		}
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

			if (!obj_adt.worldModels || obj_adt.worldModels.length === 0) {
				this._obj0_loading.delete(key);
				tile.loaded = true;
				return;
			}

			const using_names = !!obj_adt.wmoNames;
			const placements = [];

			for (const modf of obj_adt.worldModels) {
				let file_data_id;

				if (using_names) {
					const name = obj_adt.wmoNames[obj_adt.wmoOffsets[modf.mwidEntry]];
					if (!name)
						continue;

					file_data_id = listfile.getByFilename(name);
				} else {
					file_data_id = modf.mwidEntry;
				}

				if (!file_data_id || file_data_id <= 0)
					continue;

				const matrix = get_placement_matrix(modf.position, modf.rotation, modf.scale);

				const world_pos = new Float32Array([
					MAP_COORD_BASE - modf.position[0],
					modf.position[1],
					MAP_COORD_BASE - modf.position[2]
				]);

				placements.push(this._share_placement(modf.uniqueId, {
					file_data_id, matrix, world_pos,
					doodad_sets: obj_adt.getDoodadSets(modf)
				}));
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
					entry = {
						groups: null,
						bounding_box: null,
						texture_keys: null,
						doodad_data: null,
						portal_data: null,
						ref_count: 0,
						tile_placements: new Map(),
						culled_instances: [],
						culled_count: 0,
						queued: false
					};
					this._model_cache.set(id, entry);
				}

				entry.ref_count++;
				entry.tile_placements.set(key, instances);

				if (!entry.groups && !entry.queued && !this._wmo_loading.has(id) && this._has_in_range_instances(entry)) {
					entry.queued = true;
					this._wmo_load_queue.push(id);
				}

				// if WMO already loaded with doodad data, generate instances now
				if (entry.doodad_data)
					this._register_doodad_instances(id, key);
			}

			this._culled_dirty = true;
		} catch (e) {
			log.write('Failed to load obj0 (WMO) for tile ' + key + ': ' + e.message);
		}

		this._obj0_loading.delete(key);
	}

	_pump_wmo_queue() {
		while (this._wmo_loading.size < MAX_WMO_CONCURRENT && this._wmo_load_queue.length > 0) {
			const id = this._wmo_load_queue.shift();
			const entry = this._model_cache.get(id);

			if (!entry || entry.groups || this._wmo_loading.has(id))
				continue;

			this._start_wmo_load(id);
		}
	}

	async _start_wmo_load(file_data_id) {
		this._wmo_loading.add(file_data_id);

		try {
			const file = await this._casc.getFile(file_data_id);

			if (this._disposed || !this._model_cache.has(file_data_id)) {
				this._wmo_loading.delete(file_data_id);
				return;
			}

			const wmo = new WMOLoader(file, file_data_id, true);
			await wmo.load();

			if (this._disposed || !this._model_cache.has(file_data_id)) {
				this._wmo_loading.delete(file_data_id);
				return;
			}

			// extract doodad data for WMO doodad set rendering
			const entry_for_dd = this._model_cache.get(file_data_id);
			if (wmo.doodadSets && wmo.doodads && wmo.doodadSets.length > 0) {
				entry_for_dd.doodad_data = {
					sets: wmo.doodadSets,
					doodads: wmo.doodads,
					file_data_ids: wmo.fileDataIDs || null,
					doodad_names: wmo.doodadNames || null
				};

				// generate doodad instances for all existing placements
				for (const tile_key of entry_for_dd.tile_placements.keys())
					this._register_doodad_instances(file_data_id, tile_key);
			}

			// extract portal connectivity for visibility culling
			const portal_data = extract_portal_data(wmo);

			// collect material texture references
			const { material_tex_keys, unique_textures } = collect_wmo_textures(wmo);

			// load groups, build geometry + draw calls. cities have about a hundred
			const group_meta = new Array(wmo.groupCount);
			const groups = new Array(wmo.groupCount);
			let next_group = 0;

			const load_groups = async () => {
				while (next_group < wmo.groupCount && !this._disposed && this._model_cache.has(file_data_id))
					await load_group(next_group++);
			};

			const load_group = async (i) => {
				try {
					const group = await wmo.getGroup(i);

					// collect per-group metadata for portal culling
					const bb1 = group.boundingBox1;
					const bb2 = group.boundingBox2;
					group_meta[i] = {
						flags: group.flags || 0,
						bb_min: (bb1 && bb2) ? [bb1[0], bb1[2], -bb2[1]] : null,
						bb_max: (bb1 && bb2) ? [bb2[0], bb2[2], -bb1[1]] : null,
						ofs_portals: group.ofsPortals || 0,
						num_portals: group.numPortals || 0
					};

					const geo = build_group_geometry(group, wmo.ambientColor ?? 0, wmo.flags ?? 0);
					if (!geo)
						return;

					const draw_calls = build_group_draw_calls(group, wmo.materials, material_tex_keys);
					if (draw_calls.length === 0)
						return;

					groups[i] = { ...geo, draw_calls, group_index: i, box: get_vertex_box(group.vertices) };
				} catch (e) {
					group_meta[i] = { flags: 0, bb_min: null, bb_max: null, ofs_portals: 0, num_portals: 0 };
					log.write('Failed to load WMO group ' + i + ' for ' + file_data_id + ': ' + e.message);
				}
			};

			await Promise.all(Array.from({ length: MAX_GROUP_CONCURRENT }, load_groups));
			const group_data = groups.filter(Boolean);

			// finalize portal data with per-group info
			if (portal_data) {
				portal_data.group_info = group_meta;
				const p_entry = this._model_cache.get(file_data_id);
				if (p_entry)
					p_entry.portal_data = portal_data;
			}

			if (this._disposed || !this._model_cache.has(file_data_id)) {
				this._wmo_loading.delete(file_data_id);
				return;
			}

			// fetch BLP files for uncached textures
			const textures = await Promise.all([...get_used_textures(group_data)].map(async (key) => {
				if (this._texture_cache.has(key))
					return { key, blp: null };

				const { file_data_id: fid, ...wrap } = unique_textures.get(key);

				try {
					return { key, blp: await this._load_texture(fid), wrap };
				} catch (e) {
					log.write('Failed to load WMO texture ' + fid + ': ' + e.message);
					return { key, blp: null };
				}
			}));

			if (this._disposed || !this._model_cache.has(file_data_id)) {
				this._wmo_loading.delete(file_data_id);
				return;
			}

			// swizzle bounding box from WMO coords [X, Z, -Y] (already swizzled in loader)
			const bb1 = wmo.boundingBox1;
			const bb2 = wmo.boundingBox2;
			const bounding_box = (bb1 && bb2) ? {
				min: [bb1[0], bb1[2], -bb2[1]],
				max: [bb2[0], bb2[2], -bb1[1]]
			} : null;

			if (group_data.length > 0)
				this._upload_queue.push({ file_data_id, entry: this._model_cache.get(file_data_id), group_data, textures, bounding_box });
		} catch (e) {
			log.write('Failed to load WMO model ' + file_data_id + ': ' + e.message);
		}

		this._wmo_loading.delete(file_data_id);
	}

	/**
	 * upload a single texture or group, as all of those of a city would take too long at once.
	 */
	_upload_next() {
		const item = this._upload_queue[0];
		const entry = item.entry;

		// it may also have been unloaded and is loading again, which must not get only what is left.
		if (this._model_cache.get(item.file_data_id) !== entry) {
			this._upload_queue.shift();
			return;
		}

		if (!entry.groups) {
			entry.groups = [];
			entry.texture_keys = new Set();
		}

		if (item.textures.length > 0) {
			this._upload_texture(entry, item.textures.shift());
			return;
		}

		this._upload_group(entry, item.group_data.shift());

		if (item.group_data.length === 0) {
			entry.bounding_box = item.bounding_box;
			entry.queued = false;
			this._culled_dirty = true;
			this._upload_queue.shift();
		}
	}

	_upload_texture(entry, { key, blp, wrap }) {
		let cached = this._texture_cache.get(key);
		if (!cached && blp) {
			const gl_tex = new GLTexture(this.ctx);
			gl_tex.set_blp(blp, wrap);

			cached = { texture: gl_tex, ref_count: 0 };
			this._texture_cache.set(key, cached);
		}

		if (cached) {
			cached.ref_count++;
			entry.texture_keys.add(key);
		}
	}

	_upload_group(entry, geo) {
		const gl = this.gl;
		const vao = new VertexArray(this.ctx);
		vao.bind();

		vao.set_vertex_buffer(geo.vertex_data);

		const stride = WMO_VERTEX_STRIDE;

		// pos(3f) @ 0
		gl.enableVertexAttribArray(0);
		gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);

		// normal(3f) @ 12
		gl.enableVertexAttribArray(1);
		gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 12);

		// uv1(2f) @ 24
		gl.enableVertexAttribArray(4);
		gl.vertexAttribPointer(4, 2, gl.FLOAT, false, stride, 24);

		// uv2(2f) @ 32
		gl.enableVertexAttribArray(5);
		gl.vertexAttribPointer(5, 2, gl.FLOAT, false, stride, 32);

		// uv3(2f) @ 40
		gl.enableVertexAttribArray(8);
		gl.vertexAttribPointer(8, 2, gl.FLOAT, false, stride, 40);

		// uv4(2f) @ 48
		gl.enableVertexAttribArray(9);
		gl.vertexAttribPointer(9, 2, gl.FLOAT, false, stride, 48);

		// color1(4ub) @ 56
		gl.enableVertexAttribArray(6);
		gl.vertexAttribPointer(6, 4, gl.UNSIGNED_BYTE, true, stride, 56);

		// color2(4ub) @ 60
		gl.enableVertexAttribArray(7);
		gl.vertexAttribPointer(7, 4, gl.UNSIGNED_BYTE, true, stride, 60);

		// color3(4ub) @ 64
		gl.enableVertexAttribArray(10);
		gl.vertexAttribPointer(10, 4, gl.UNSIGNED_BYTE, true, stride, 64);

		vao.set_index_buffer(geo.index_data);

		entry.groups.push({
			vao,
			opaque_calls: geo.draw_calls.filter(dc => !is_transparent(dc)),
			transparent_calls: geo.draw_calls.filter(is_transparent),
			group_index: geo.group_index,
			box: geo.box
		});
	}

	_rebuild_culled_lists(camera_pos) {
		this._culled_dirty = false;
		const rd_sq = this.render_distance * this.render_distance;

		for (const entry of this._model_cache.values()) {
			if (!entry.groups)
				continue;

			// several tiles can have the same one
			const culled = new Set();

			for (const instances of entry.tile_placements.values()) {
				for (const inst of instances) {
					// global WMO: always visible, gated by _global_enabled
					if (inst.is_global) {
						if (this._global_enabled)
							culled.add(inst);

						continue;
					}

					if (!this.enabled)
						continue;

					const dx = inst.world_pos[0] - camera_pos[0];
					const dy = inst.world_pos[1] - camera_pos[1];
					const dz = inst.world_pos[2] - camera_pos[2];

					if (dx * dx + dy * dy + dz * dz <= rd_sq)
						culled.add(inst);
				}
			}

			// compute per-instance portal visibility
			if (entry.portal_data) {
				for (const inst of culled) {
					const cam_local = transform_point_to_local(camera_pos, inst.matrix);
					inst.visible_groups = cam_local ? compute_visible_groups(cam_local, entry.portal_data) : null;
				}
			}

			entry.culled_instances = [...culled];
			entry.culled_count = culled.size;
		}
	}

	_has_in_range_instances(entry) {
		const rd_sq = this.render_distance * this.render_distance;
		const cam = this._last_cam;

		for (const instances of entry.tile_placements.values()) {
			for (const inst of instances) {
				if (inst.is_global)
					return true;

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
			if (entry.groups || entry.queued || this._wmo_loading.has(id))
				continue;

			if (this._has_in_range_instances(entry)) {
				entry.queued = true;
				this._wmo_load_queue.push(id);
			}
		}
	}

	_dispose_model(file_data_id) {
		const entry = this._model_cache.get(file_data_id);
		if (!entry)
			return;

		if (this._selected_id === file_data_id)
			this.deselect();

		if (entry.groups) {
			for (const group of entry.groups)
				group.vao.dispose();
		}

		this._release_textures(entry.texture_keys);

		this._model_cache.delete(file_data_id);
	}

	pick(ray_origin, ray_dir) {
		let best_t = Infinity;
		let best_id = 0;
		let best_inst = null;
		const rd_sq = this.render_distance * this.render_distance;

		for (const [id, entry] of this._model_cache) {
			if (!entry.groups || !entry.bounding_box)
				continue;

			const bb = entry.bounding_box;

			for (const instances of entry.tile_placements.values()) {
				for (const inst of instances) {
					if (inst.is_global) {
						if (!this._global_enabled)
							continue;
					} else {
						if (!this.enabled)
							continue;

						const dx = inst.world_pos[0] - this._last_cam[0];
						const dy = inst.world_pos[1] - this._last_cam[1];
						const dz = inst.world_pos[2] - this._last_cam[2];

						if (dx * dx + dy * dy + dz * dz > rd_sq)
							continue;
					}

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
			return { file_data_id: best_id, instance: best_inst, t: best_t };
		}

		return null;
	}

	dispose() {
		this._remove_all_doodad_instances();

		this._wmo_load_queue.length = 0;
		this._wmo_loading.clear();

		super.dispose();
	}
}

module.exports = WMORenderer;
