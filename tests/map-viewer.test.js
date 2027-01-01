/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { require_source } = require('./headless');

const { TILE_SIZE } = require_source('constants').GAME;
const GLTexture = require_source('3D/gl/GLTexture');
const M2Loader = require_source('3D/loaders/M2Loader');
const SKELLoader = require_source('3D/loaders/SKELLoader');
const { resolve_animation_alias } = require_source('3D/loaders/M2Generics');
const M2LegacyRendererGL = require_source('3D/renderers/M2LegacyRendererGL');
const M2RendererGL = require_source('3D/renderers/M2RendererGL');
const M3RendererGL = require_source('3D/renderers/M3RendererGL');
const BufferWrapper = require_source('buffer');
const FogDataProvider = require_source('map-viewer/FogDataProvider');
const GroundBlender = require_source('map-viewer/GroundBlender');
const LiquidRenderer = require_source('map-viewer/LiquidRenderer');
const M2Renderer = require_source('map-viewer/M2Renderer');
const MapObjectRenderer = require_source('map-viewer/MapObjectRenderer');
const PerspectiveCamera = require_source('map-viewer/PerspectiveCamera');
const { get_object_details, describe_object } = require_source('map-viewer/object-details');
const { get_placement_matrix } = require_source('3D/Transforms');
const SkyboxM2Renderer = require_source('map-viewer/SkyboxM2Renderer');
const TerrainRenderer = require_source('map-viewer/TerrainRenderer');
const WMORenderer = require_source('map-viewer/WMORenderer');
const { build_model_geometry, build_draw_calls, compute_bone_matrices, create_effects, get_texture_loads, is_pose_fixed, load_animation } = require_source('map-viewer/m2-model');
const { blend_chunk } = require_source('workers/ground-blender');
const { get_frustum_planes, get_local_planes, is_box_visible, is_sphere_visible, get_box_sphere, get_vertex_box, set_world_sphere } = require_source('map-viewer/culling');

const get_camera = (position, target) => {
	const camera = new PerspectiveCamera(60, 16 / 9, 1, 1000);
	camera.position = position;
	camera.lookAt(...target);
	return camera;
};

const transform = (matrix, [x, y, z, w = 1]) => [0, 1, 2, 3].map(i => matrix[i] * x + matrix[i + 4] * y + matrix[i + 8] * z + matrix[i + 12] * w);

// turned around the vertical axis, with the same scale for all axes.
const get_matrix = (angle, scale, [x, y, z]) => {
	const sin = Math.sin(angle) * scale, cos = Math.cos(angle) * scale;
	return Float32Array.of(cos, 0, -sin, 0, 0, scale, 0, 0, sin, 0, cos, 0, x, y, z, 1);
};

test('objects are only skipped if no part of them is in view', () => {
	const camera = get_camera([10, 20, 30], [60, 10, 5]);
	const planes = get_frustum_planes(new Float32Array(24), camera.view_matrix, camera.projection_matrix);
	const sphere = new Float32Array(4);
	const skipped = { box: 0, sphere: 0 };

	// always the same positions, so that this either always fails or never does.
	let seed = 1;
	const random = (min, max) => min + (seed = seed * 16807 % 2147483647) / 2147483647 * (max - min);

	for (let i = 0; i < 2000; i++) {
		const min = [random(-9, 0), random(-9, 0), random(-9, 0)];
		const box = [...min, ...min.map(value => value + random(0, 20))];
		const matrix = get_matrix(random(0, 7), random(0.2, 3), [random(-150, 150), random(-80, 80), random(-150, 150)]);

		const is_in_view = Array.from({ length: 200 }).some(() => {
			const point = [0, 1, 2].map(axis => random(box[axis], box[axis + 3]));
			const [x, y, z, w] = transform(camera.projection_matrix, transform(camera.view_matrix, transform(matrix, point)));
			return Math.abs(x) <= w && Math.abs(y) <= w && Math.abs(z) <= w;
		});

		const box_visible = is_box_visible(get_local_planes(new Float32Array(24), planes, matrix), box);
		set_world_sphere(sphere, 0, get_box_sphere(box), matrix);
		const sphere_visible = is_sphere_visible(planes, sphere, 0);

		assert.ok(!is_in_view || (box_visible && sphere_visible), 'visible object ' + i + ' was skipped');
		skipped.box += box_visible ? 0 : 1;
		skipped.sphere += sphere_visible ? 0 : 1;
	}

	// most of them are behind the camera or next to its view.
	assert.ok(skipped.box > 1400 && skipped.sphere > 1200, JSON.stringify(skipped));
	assert.deepEqual(get_vertex_box([1, 2, 3, -4, 5, 0]), [-4, 2, 0, 1, 5, 3]);
});

test('doodads which are off screen are neither drawn nor animated', () => {
	const uploads = [];
	const renderer = Object.assign(Object.create(M2Renderer.prototype), {
		gl: { bindBuffer() {}, bufferData() {}, bufferSubData: (target, ofs, data, start, length) => uploads.push([...data.subarray(start, length)]) },
		render_distance: 500,
		_frustum_planes: new Float32Array(24),
		_visible_matrices: new Float32Array(0)
	});

	const poses = [];
	const add_model = (...positions) => ({
		...renderer._create_model_entry(),
		vao: {},
		sphere: [0, 0, 0, 1],
		tile_instances: new Map([['tile', positions.map(position => ({ matrix: get_matrix(0, 1, position), world_pos: position }))]]),
		bones: [],
		bone_ubo: { set_mat4_array() {}, upload() { poses.push(this); } },
		anim_index: 0,
		anim_duration: 1000
	});

	const both_sides = add_model([50, 0, 0], [-50, 0, 0], [60, 0, 0], [900, 0, 0]);
	const behind = add_model([-70, 0, 0]);
	renderer._model_cache = new Map([[1, both_sides], [2, behind]]);
	renderer._rebuild_instance_buffers([0, 0, 0]);

	const draw = target => {
		const camera = get_camera([0, 0, 0], target);
		uploads.length = poses.length = 0;
		renderer._advance_animations(0.1);
		renderer._cull_instances(camera.view_matrix, camera.projection_matrix);
		renderer._update_poses();
		return [both_sides.visible_count, behind.visible_count];
	};

	assert.deepEqual(draw([1, 0, 0]), [2, 0]);
	assert.deepEqual(uploads.map(data => [data[12], data[28]]), [[50, 60]]);
	assert.deepEqual(poses, [both_sides.bone_ubo]);

	// nothing has to be uploaded again while the camera stays where it is.
	assert.deepEqual(draw([1, 0, 0]), [2, 0]);
	assert.equal(uploads.length, 0);

	// animations continue off screen, so they are where they should be once they are visible.
	assert.deepEqual(draw([-1, 0, 0]), [1, 1]);
	assert.deepEqual(uploads.map(data => data[12]), [-50, -70]);
	assert.deepEqual(poses, [both_sides.bone_ubo, behind.bone_ubo]);
	assert.equal(Math.round(behind.anim_time), 300);
	assert.equal(both_sides.instance_count, 3);
});

test('only doodads which are placed or removed are sorted again while the camera stands still', () => {
	const uploads = [];
	const renderer = Object.assign(Object.create(M2Renderer.prototype), {
		gl: { bindBuffer() {}, bufferData: (target, size) => uploads.push(size / 64) },
		enabled: true,
		render_distance: 500,
		_last_cam: new Float32Array(3),
		_visible_matrices: new Float32Array(0),
		_model_cache: new Map(),
		_model_loading: new Set(),
		_model_load_queue: [],
		_obj0_loading: new Set(),
		_obj0_load_queue: [],
		_upload_queue: [],
		_outdated_models: new Set()
	});

	const get_placement = (file_data_id, x) => ({ file_data_id, matrix: get_matrix(0, 1, [x, 0, 0]), world_pos: [x, 0, 0] });
	for (const id of [1, 2])
		renderer._model_cache.set(id, { ...renderer._create_model_entry(), vao: {}, sphere: [0, 0, 0, 1] });

	const update = (camera_x = 0) => {
		uploads.length = 0;
		renderer.update([camera_x, 0, 0]);
		return [[1, 2].map(id => renderer._model_cache.get(id).instance_count), uploads.length];
	};

	renderer.add_instances('tile', [get_placement(1, 10), get_placement(1, 20), get_placement(2, 510)]);
	assert.deepEqual(update(), [[2, 0], 1]);
	assert.deepEqual(update(), [[2, 0], 0]);

	renderer.add_instances('building', [get_placement(2, 30)]);
	assert.deepEqual(update(), [[2, 1], 1]);

	// too short to sort all of them again, so those which change don't use the new position either.
	renderer.add_instances('building', [get_placement(2, 40)]);
	assert.deepEqual(update(20), [[2, 1], 1]);
	assert.deepEqual(update(40), [[2, 2], 2]);

	renderer.remove_instances('building');
	assert.deepEqual(update(40), [[2, 1], 1]);
});

test('buildings and doodads which reach into several tiles are only drawn once', () => {
	const get_renderer = (Renderer, state) => Object.assign(Object.create(Renderer.prototype), {
		gl: { bindBuffer() {}, bufferData() {} },
		enabled: true,
		render_distance: 500,
		_last_cam: new Float32Array(3),
		_model_cache: new Map(),
		_tile_data: new Map(),
		_placements: new Map(),
		_obj0_loading: new Set(),
		_dispose_model(id) { this._model_cache.delete(id); },
		...state
	});

	const doodads = get_renderer(M2Renderer, { _visible_matrices: new Float32Array(0), _outdated_models: new Set(), _model_loading: new Set(), _model_load_queue: [] });
	const buildings = get_renderer(WMORenderer, { _m2_renderer: doodads, _doodads_enabled: true });
	const [building_id, chair_id, tree_id] = [1, 2, 3];

	const doodad_data = {
		sets: [{ firstInstanceIndex: 0, doodadCount: 2 }],
		doodads: [1, 2].map(x => ({ offset: 0, position: [x, 0, 0], rotation: [0, 0, 0, 1], scale: 1 })),
		file_data_ids: [chair_id]
	};

	const load_tile = (key, building_ids, tree_ids) => {
		const add = (renderer, file_data_id, unique_ids, properties) => {
			// a tree next to another one is not the same, even if they are in the same place.
			const placements = unique_ids.map(id => renderer._share_placement(id, { file_data_id, matrix: get_matrix(0, 1, [10, 0, 0]), world_pos: new Float32Array([10, 0, 0]), ...properties }));
			renderer._tile_data.set(key, { placements });
			return placements;
		};

		doodads.add_instances(key, add(doodads, tree_id, tree_ids));

		const placements = add(buildings, building_id, building_ids, { doodad_sets: [0] });
		if (!buildings._model_cache.has(building_id))
			buildings._model_cache.set(building_id, { groups: [], doodad_data, tile_placements: new Map(), ref_count: 0 });

		const entry = buildings._model_cache.get(building_id);
		entry.tile_placements.set(key, placements);
		entry.ref_count++;
		buildings._register_doodad_instances(building_id, key);
	};

	const unload_tile = key => {
		buildings.on_tile_unloaded(key);
		doodads.on_tile_unloaded(key);
	};

	const get_counts = () => {
		for (const entry of doodads._model_cache.values())
			Object.assign(entry, { vao: {}, sphere: [0, 0, 0, 1] });

		buildings._rebuild_culled_lists([0, 0, 0]);
		doodads._rebuild_instance_buffers([0, 0, 0]);
		return [buildings.instance_count, ...[chair_id, tree_id].map(id => doodads._model_cache.get(id)?.instance_count ?? 0)];
	};

	load_tile('a', [100], [7]);
	assert.deepEqual(get_counts(), [1, 2, 1]);

	load_tile('b', [100, 101], [7, 8]);
	assert.deepEqual(get_counts(), [2, 4, 2]);

	// they stay for as long as one of their tiles does, no matter which one was first.
	unload_tile('a');
	assert.deepEqual(get_counts(), [2, 4, 2]);

	load_tile('a', [100], [7]);
	unload_tile('b');
	assert.deepEqual(get_counts(), [1, 2, 1]);

	unload_tile('a');
	assert.deepEqual(get_counts(), [0, 0, 0]);
	assert.deepEqual([buildings._placements.size, doodads._placements.size], [0, 0]);
});

test('uploads of the map viewer end when their time is over, but never stop', (context) => {
	let time = 0;
	context.mock.method(performance, 'now', () => time);

	const uploaded = [];
	const renderer = Object.assign(Object.create(MapObjectRenderer.prototype), {
		_upload_queue: [1, 1, 1, 1, 1, 50, 50, 1],
		_upload_next() {
			const duration = this._upload_queue.shift();
			uploaded.push(duration);
			time += duration;
		}
	});

	const frames = [];
	while (renderer._upload_queue.length > 0) {
		renderer._process_uploads();
		frames.push(uploaded.splice(0));
	}

	assert.deepEqual(frames, [[1, 1, 1, 1], [1, 50], [50], [1]]);
});

test('buildings are uploaded in parts, and start again if they were unloaded in between', () => {
	const uploaded = [];
	const renderer = Object.assign(Object.create(WMORenderer.prototype), {
		_model_cache: new Map(),
		_texture_cache: new Map([[1, { ref_count: 0 }], [2, { ref_count: 3 }]]),
		_upload_queue: [],
		_upload_group: (entry, group) => uploaded.push([entry.name, group])
	});

	const load = name => {
		const entry = { name, groups: null, queued: true };
		renderer._model_cache.set(5, entry);
		renderer._upload_queue.push({ file_data_id: 5, entry, group_data: ['a', 'b'], textures: [1, 2, 3].map(key => ({ key, blp: null })), bounding_box: {} });
		return entry;
	};

	const old = load('old');
	for (let i = 0; i < 4; i++)
		renderer._upload_next();

	// the third texture could not be read
	assert.deepEqual([...old.texture_keys], [1, 2]);
	assert.deepEqual([...renderer._texture_cache.values()].map(texture => texture.ref_count), [1, 4]);
	assert.deepEqual(uploaded.splice(0), [['old', 'a']]);
	assert.equal(old.queued, true);

	const current = load('current');
	while (renderer._upload_queue.length > 0)
		renderer._upload_next();

	assert.deepEqual(uploaded, [['current', 'a'], ['current', 'b']]);
	assert.deepEqual([...current.texture_keys], [1, 2]);
	assert.equal(current.queued, false);
	assert.ok(current.bounding_box);
});

test('models which repeat the same texture in different ways do not depend on which one loads first', () => {
	const get_draw_calls = (...flags) => build_draw_calls({
		textures: flags.map(flags => ({ fileDataID: 50, flags })),
		textureCombos: flags.map((_, i) => i),
		colors: [],
		transparencyLookup: [],
		textureWeights: [],
		textureTransformsLookup: [],
		textureTransforms: []
	}, {
		subMeshes: [{ triangleStart: 0, triangleCount: 3 }],
		textureUnits: flags.map((_, i) => ({ skinSectionIndex: 0, textureCount: 1, textureComboIndex: i, shaderID: 0 }))
	});

	// other flags have nothing to do with this
	const cache = new Map();
	const get_loads = draw_calls => [...get_texture_loads(draw_calls, cache)].map(([key, { file_data_id, flags }]) => [key, file_data_id, flags]);
	const [repeated, clamped] = [get_draw_calls(0x3, 0x7), get_draw_calls(0x0)];
	assert.deepEqual(get_loads(repeated), [[203, 50, 0x3]]);

	cache.set(repeated[0].tex_keys[0], {});
	assert.deepEqual(get_loads(repeated), []);
	assert.deepEqual(get_loads(clamped), [[200, 50, 0x0]]);
	assert.equal(new Set([[false, false], [true, false], [false, true], [true, true]].map(wrap => GLTexture.get_cache_key(50, ...wrap))).size, 4);
	assert.equal(GLTexture.get_cache_key(0, true, true), 0);
});

test('ground of the map viewer has all of its layers, and leaves out those without a texture', () => {
	const atlas_size = 1024;
	const get_texture = (width, height, ...color) => ({ width, height, pixels: Uint8Array.from({ length: width * height * 4 }, (_, i) => color[i % 4]) });
	const textures = { 1: get_texture(8, 4, 200, 100, 0, 255), 2: get_texture(2, 2, 0, 200, 100, 255), 3: get_texture(4, 4, 100, 100, 200, 255) };
	textures[1].pixels.set([1, 2, 3], (1 * 8 + 1) * 4);

	const chunk = {
		layers: [{ textureId: 0 }, { textureId: 1 }, { textureId: 2 }, { textureId: 3 }],
		alphaLayers: [255, 0, 255, 128].map(value => new Uint8Array(64 * 64).fill(value))
	};
	chunk.alphaLayers[1].fill(51, 63 * 64);

	const atlas = new Uint8Array(atlas_size * atlas_size * 4);
	const get_pixel = (x, y) => [...atlas.subarray((y * atlas_size + x) * 4, (y * atlas_size + x) * 4 + 4)];

	// the third one does not exist
	blend_chunk(atlas, 1, 2, chunk, [1, 2, 4, 3], { get_texture: id => textures[id] });
	const blend = (from, to, alpha) => from + (to - from) * alpha / 255;
	const get_color = (...alphas) => [[200, 0, 100], [100, 200, 100], [0, 100, 200]].map(([a, b, c]) => Math.floor(blend(blend(a, b, alphas[0]), c, alphas[1])));
	assert.deepEqual(get_pixel(128, 64), [...get_color(0, 128), 255]);
	assert.deepEqual(get_pixel(191, 127), [...get_color(51, 128), 255]);
	assert.deepEqual([get_pixel(127, 64), get_pixel(192, 64), get_pixel(128, 63), get_pixel(128, 128)], Array(4).fill([0, 0, 0, 0]));
});

test('ground is blended in another thread, and tiles which fail do not stop the others', async () => {
	const get_chunk = (id, ...data) => {
		const contents = Buffer.concat(data.map(part => Buffer.from(part.buffer, part.byteOffset, part.byteLength)));
		const header = Buffer.alloc(8);
		header.write([...id].reverse().join(''), 'latin1');
		header.writeUInt32LE(contents.length, 4);
		return Buffer.concat([header, contents]);
	};

	// two textures with 4 x 4 pixels of DXT1, one of them red and the other blue
	const get_texture = color => get_chunk('TXMD', Uint16Array.of(color, 0, 0, 0));
	const get_entry = (id, offset) => Buffer.concat([Buffer.from(Uint32Array.of(id, offset).buffer), Buffer.of(4, 4, 1, 0)]);
	const textures = Buffer.concat([
		get_chunk('TXVR', Uint32Array.of(1)),
		get_chunk('TXBT', get_entry(10, 0), get_entry(20, 16)),
		get_texture(0xF800),
		get_texture(0x001F)
	]);

	// the second texture covers a fifth of the first chunk, and the last chunk only has the first one
	const get_layers = (...ids) => get_chunk('MCLY', Uint32Array.from(ids.flatMap((id, i) => [id, i > 0 ? 0x100 : 0, 0, 0])));
	const get_tile = (...ids) => new BufferWrapper(Buffer.concat([
		get_chunk('MDID', Uint32Array.from(ids)),
		get_chunk('MCNK', get_layers(0, 1), get_chunk('MCAL', new Uint8Array(4096).fill(51))),
		...Array.from({ length: 254 }, () => get_chunk('MCNK')),
		get_chunk('MCNK', get_layers(0))
	]));

	const blender = new GroundBlender(new BufferWrapper(textures), 0x4);
	const get_pixel = (atlas, x, y) => [...atlas.subarray((y * 1024 + x) * 4, (y * 1024 + x) * 4 + 4)];

	try {
		const tiles = [get_tile(10, 20), new BufferWrapper(get_chunk('MCNK', get_layers(0, 1), get_chunk('MCAL', new Uint8Array(10)))), get_tile(20, 10), new BufferWrapper(get_chunk('MCNK'))];
		const [first, broken, second, empty] = await Promise.all(tiles.map(tile => blender.blend(tile)));

		assert.equal(first.length, 1024 * 1024 * 4);
		assert.deepEqual([get_pixel(first, 0, 0), get_pixel(first, 64, 0), get_pixel(first, 1023, 1023)], [[204, 0, 51, 255], [0, 0, 0, 0], [255, 0, 0, 255]]);
		assert.deepEqual([get_pixel(second, 63, 63), get_pixel(second, 1023, 1023)], [[51, 0, 204, 255], [0, 0, 255, 255]]);
		assert.deepEqual([broken, empty], [null, null]);

		// nothing waits forever for a thread which has stopped
		const waiting = blender.blend(get_tile(10, 20));
		blender.dispose();
		assert.equal(await waiting, null);
		assert.equal(await blender.blend(get_tile(10, 20)), null);
	} finally {
		blender.dispose();
	}
});

test('only doodads which move get a new pose', () => {
	const none = { timestamps: [], values: [] };
	const get_bone = tracks => ({ parentBone: -1, pivot: [1, 2, 3], translation: none, rotation: none, scale: none, ...tracks });
	const get_track = (...timestamps) => ({ timestamps: [timestamps], values: [timestamps.map(time => [time, 1, 1, 1])] });

	const moving = get_bone({ translation: get_track(0, 500) });
	const fixed = [get_bone(), get_bone({ translation: get_track(0), rotation: get_track(300), scale: get_track(20) })];

	assert.equal(is_pose_fixed(fixed, 0), true);
	for (const name of ['translation', 'rotation', 'scale'])
		assert.equal(is_pose_fixed([...fixed, get_bone({ [name]: get_track(0, 500) })], 0), false);

	// it moves, but not during this animation
	assert.equal(is_pose_fixed([moving], 1), true);

	const get_pose = (bones, time) => {
		const matrices = new Float32Array(bones.length * 16);
		compute_bone_matrices(bones, 0, time, matrices, new Float32Array(0), []);
		return [...matrices];
	};

	// this loops during all animations, which only the first has keyframes for
	const looping = get_bone({ translation: { ...get_track(0, 500), globalSeq: 0 } });
	assert.equal(is_pose_fixed([looping], 1), false);

	const [first, second] = [0, 1].map(anim_index => {
		const matrices = new Float32Array(16);
		compute_bone_matrices([looping], anim_index, 0, matrices, new Float32Array([250]), [500]);
		return [...matrices];
	});

	assert.deepEqual(first, second);
	assert.notDeepEqual(first, get_pose([looping], 0));

	assert.deepEqual(get_pose(fixed, 0), get_pose(fixed, 250));
	assert.notDeepEqual(get_pose([moving], 0), get_pose([moving], 250));

	const updates = [];
	const get_entry = (name, bones) => ({
		bones, anim_index: 0, anim_time: 250, visible_count: 1, pose_outdated: true, is_pose_fixed: is_pose_fixed(bones, 0),
		bone_matrices: new Float32Array(bones.length * 16),
		global_seq_times: [], global_loops: [],
		bone_ubo: { set_mat4_array() {}, upload: () => updates.push(name + ' pose') },
		effects: { update: () => updates.push(name + ' textures') }
	});

	const entries = [get_entry('moving', [moving]), get_entry('fixed', fixed)];
	M2Renderer.prototype._update_poses.call({ _model_cache: new Map(entries.entries()) });
	assert.deepEqual(updates, ['moving pose', 'moving textures', 'fixed textures']);
	assert.ok(entries.every(entry => !entry.pose_outdated));
});

// a model with a texture unit for each of these, and a surface which has none.
const get_effects_model = (...units) => {
	const get_track = (timestamps, values, globalSeq = 0xFFFF) => ({ interpolation: 1, globalSeq, timestamps, values });
	const still = get_track([[0]], [[32767]]);
	const none = get_track([], []);

	const m2 = {
		bones: [{ parentBone: -1, pivot: [0, 0, 0] }],
		animations: [{ id: 0, duration: 1000, flags: 0x20 }],
		loadAnimsForIndex() {},
		globalLoops: [400],
		materials: [{ blendingMode: 0, flags: 0 }, { blendingMode: 2, flags: 0x10 }, { blendingMode: 4, flags: 0x10 }],
		textures: [{ fileDataID: 7, flags: 0 }],
		textureCombos: [0],
		colors: [
			{ color: get_track([[0]], [[[1, 1, 1]]]), alpha: still },
			{ color: get_track([[0]], [[[1, 0.5, 0]]]), alpha: get_track([[0, 1000]], [[0, 32768]]) }
		],
		textureWeights: [still, get_track([[0]], [[0]]), get_track([[0, 400]], [[0, 32768]], 0)],
		transparencyLookup: [0, 1, 2, 0],
		textureTransforms: [
			// this has an animation, but no keyframes for it
			{ translation: get_track([[0, 1000]], [[[0, 0, 0], [0, 1, 0]]]), rotation: get_track([[]], [[]]), scaling: none },
			{ translation: get_track([[0]], [[[0, 0, 0]]]), rotation: none, scaling: none }
		],
		textureTransformsLookup: [1, 0, 0xFFFF]
	};

	const unit = { textureCount: 1, shaderID: 0, textureComboIndex: 0, materialIndex: 0, materialLayer: 0, priority: 0, colorIndex: 0xFFFF, textureWeightComboIndex: 0xFFFF, textureTransformComboIndex: 0xFFFF };
	const skin = {
		subMeshes: [0, 1, 2, 3].map(i => ({ triangleStart: i * 3, triangleCount: 3 })),
		textureUnits: units.map(properties => ({ ...unit, ...properties }))
	};

	return { m2, skin };
};

test('surfaces of doodads and skies have all of their layers, in the order of the game', () => {
	const { m2, skin } = get_effects_model(
		{ skinSectionIndex: 1, materialIndex: 1, priority: 3 },
		{ skinSectionIndex: 1, materialIndex: 1, priority: -2, materialLayer: 1 },
		{ skinSectionIndex: 0, materialIndex: 2, priority: -2 },
		{ skinSectionIndex: 2, priority: 5 },
		{ skinSectionIndex: 9 }
	);

	const get_order = () => build_draw_calls(m2, skin).map(dc => [dc.start / 3, dc.priority, dc.layer]);
	assert.deepEqual(get_order(), [[2, 5, 0], [0, -2, 0], [1, -2, 1], [1, 3, 0]]);
});

test('doodads are tinted, fade and move their textures, and are not drawn while invisible', async () => {
	const { m2, skin } = get_effects_model(
		{ skinSectionIndex: 0, colorIndex: 1, textureTransformComboIndex: 1 },
		{ skinSectionIndex: 1, textureWeightComboIndex: 1 },
		{ skinSectionIndex: 2, colorIndex: 0, textureWeightComboIndex: 0, textureTransformComboIndex: 0 },
		{ skinSectionIndex: 3, textureWeightComboIndex: 2, materialIndex: 1 }
	);

	const animation = await load_animation(m2);
	const draw_calls = build_draw_calls(m2, skin);
	const effects = create_effects(m2, draw_calls, animation);

	// what never changes is left out, here everything except for the second texture layer.
	assert.deepEqual(draw_calls.map(dc => dc.has_effects), [true, true, true, true]);
	assert.deepEqual([draw_calls[2].color_idx, draw_calls[2].tex_matrix_idxs[0], draw_calls[2].tex_weight_idxs[0]], [-1, -1, -1]);

	const uniforms = {};
	const drawn = [];
	const accept_all = known => new Proxy(known, { get: (target, key) => target[key] ?? (() => {}) });
	const set_uniform = (name, ...values) => uniforms[name] = values;
	const renderer = Object.assign(Object.create(M2Renderer.prototype), {
		enabled: true,
		ctx: accept_all({}),
		gl: accept_all({ drawElementsInstanced: (mode, count, type, start) => drawn.push([start / 6, ...uniforms.u_mesh_color, uniforms.u_tex_matrix1[1][13]]) }),
		shader: accept_all({ set_uniform_4f: set_uniform, set_uniform_mat4: set_uniform }),
		_texture_cache: new Map(),
		_default_texture: { bind() {} },
		_cull_instances() {}
	});

	const entry = { ...renderer._create_model_entry(), ...animation, opaque_calls: draw_calls.slice(0, 3), transparent_calls: draw_calls.slice(3), effects, vao: { bind() {} }, bone_ubo: accept_all({}), bone_matrices: new Float32Array(16), instance_count: 1, visible_count: 1 };
	renderer._model_cache = new Map([[1, entry]]);

	const draw = seconds => {
		drawn.length = 0;
		renderer._advance_animations(seconds);
		renderer.prepare(null, null);
		renderer.render(null, null, null, false);
		assert.ok(drawn.every(([submesh]) => submesh !== 3), 'liquids have to be drawn before transparent parts');

		renderer.render(null, null, null, true);
		return drawn;
	};

	// surface, tint, opacity and movement. the last one has a loop of its own.
	assert.deepEqual(draw(0), [[2, 1, 1, 1, 1, 0]]);
	assert.deepEqual(draw(0.5), [[0, 1, 0.5, 0, 0.5, 0.5], [2, 1, 1, 1, 1, 0], [3, 1, 1, 1, 0.25, 0]]);

	// most models have nothing to calculate.
	const still = get_effects_model({ skinSectionIndex: 0, colorIndex: 0, textureWeightComboIndex: 3, textureTransformComboIndex: 2 });
	const still_calls = build_draw_calls(still.m2, still.skin);
	assert.equal(create_effects(still.m2, still_calls, await load_animation(still.m2)), null);
	assert.equal(still_calls[0].has_effects, false);
});

test('skies change with the time of day, while their loops go on', async () => {
	const { m2, skin } = get_effects_model({ skinSectionIndex: 0, colorIndex: 1 }, { skinSectionIndex: 1, textureWeightComboIndex: 2 }, { skinSectionIndex: 2, textureWeightComboIndex: 1, flags: 0x40 });
	const draw_calls = build_draw_calls(m2, skin);
	const animation = await load_animation(m2);
	const effects = create_effects(m2, draw_calls, animation);
	const renderer = Object.assign(Object.create(SkyboxM2Renderer.prototype), {
		_flags: 0x1,
		_animation: animation,
		_effects: effects,
		_bone_matrices: new Float32Array(16),
		_bone_ubo: { set_mat4_array() {}, upload() {} }
	});

	const get_opacity = (seconds, time_of_day) => {
		renderer._update_animation(seconds, time_of_day);
		return [effects.tints[7], effects.tex_weights[2]];
	};

	assert.deepEqual(get_opacity(0.1, 1440), [0.5, 0.25]);
	assert.deepEqual(get_opacity(0.1, 1440), [0.5, 0.5]);
	assert.deepEqual(get_opacity(0, 720), [0.25, 0.5]);

	renderer._flags = 0;
	assert.deepEqual(get_opacity(0.25, 720), [0.5, 0.125]);

	// this only hides its first texture, so that another one can take its place.
	const uniforms = {};
	const set_uniform = (name, ...values) => uniforms[name] = values;
	assert.ok(effects.apply({ set_uniform_3f: set_uniform, set_uniform_4f: set_uniform, set_uniform_mat4() {} }, draw_calls[2]));
	assert.deepEqual([uniforms.u_mesh_color[3], ...uniforms.u_tex_sample_alpha], [1, 0, 0.125, 1]);
});

test('ground which loads after the camera has stopped is not left without its textures', () => {
	const textured = [];
	const renderer = Object.assign(Object.create(TerrainRenderer.prototype), {
		camera_pos: [0, 0, 0],
		render_distance: 8,
		full_lod_distance: 12,
		texture_mode: 'Full',
		_tiles: new Map(),
		_tile_info: new Map(),
		_loading: new Set(),
		_load_queue: [],
		_upload_queue: [],
		_full_loading: new Set(),
		_full_load_queue: [],
		_full_upload_queue: [],
		_upload_tile: ({ x, y }) => ({ x, y, full: null, chunk_count: 256 }),
		_start_full_load(key) {
			textured.push(key);
			this._tiles.get(key).full = {};
		}
	});

	// in the middle of the tile at 31, 31
	const camera = [TILE_SIZE / 2, 0, TILE_SIZE / 2];
	const load = (x, y) => {
		const key = x + '_' + y;
		renderer._loading.add(key);
		renderer._upload_queue.push({ key, geo: { x, y } });
		renderer.update(camera);
	};

	renderer.update(camera);
	load(31, 31);
	load(32, 31);
	load(33, 31);
	assert.deepEqual(textured, ['31_31', '32_31']);

	// other modes do not need them, until this one is selected again
	renderer.set_texture_mode('Minimap');
	load(30, 31);
	assert.equal(textured.length, 2);

	renderer.set_texture_mode('Full');
	renderer.update(camera);
	assert.deepEqual(textured.slice(2).sort(), ['30_31', '31_31', '32_31']);
});

test('textures with too little data for a small level are complete', () => {
	const levels = [];
	const gl = new Proxy({ compressedTexImage2D: (target, level, format, width, height, border, data) => levels.push([...data]) }, {
		get: (target, key) => target[key] ?? (() => {})
	});
	const upload = (format, ...mipmaps) => {
		levels.length = 0;
		new GLTexture({ gl, ext_s3tc: true, edit_texture: () => {} }).set_compressed(mipmaps.map(([width, height, ...data]) => ({ width, height, data: Uint8Array.from(data) })), format);
		return levels;
	};

	const a = [1, 2, 3, 4, 5, 6, 7, 8];
	const b = [9, 10, 11, 12, 13, 14, 15, 16];
	assert.deepEqual(upload(GLTexture.DXT1_RGB, [4, 8, ...a, ...b], [2, 8, ...a], [1, 4, ...b]), [[...a, ...b], [...a, ...a], b]);
	assert.deepEqual(upload(GLTexture.DXT5, [2, 8, ...a, ...b], [1, 1, ...a, ...b, ...a]), [[...a, ...b, ...a, ...b], [...a, ...b]]);
	assert.deepEqual(upload(GLTexture.DXT3, [4, 4]), [new Array(16).fill(0)]);
});

test('both texture layers of models are the same way up, in previews and maps', async () => {
	const skin = { triangles: [0, 0, 0], indices: [0], subMeshes: [], textureUnits: [] };
	const model = {
		vertices: [1, 2, 3],
		normals: [0, 1, 0],
		uv: [0.25, 0.125],
		uv2: [0.5, 0.0625],
		boneIndices: [0, 0, 0, 0],
		boneWeights: [255, 0, 0, 0],
		getSkin: () => skin,
		geosets: []
	};

	const get_layers = data => [...new Float32Array(data, 32, 4)];
	const get_preview_layers = async (Renderer, load) => {
		const uploads = [];
		const accept_all = known => new Proxy(known, { get: (target, key) => target[key] ?? (() => {}) });
		const gl = accept_all({ bufferData: (target, data) => uploads.push(data) });
		const renderer = Object.assign(Object.create(Renderer.prototype), {
			gl,
			ctx: accept_all({ gl }),
			m2: model,
			m3: model,
			vaos: [],
			buffers: [],
			ubos: [],
			draw_calls: [],
			_create_skeleton() {},
			_create_bones_ubo() {}
		});

		await load(renderer);
		return get_layers(uploads[0]);
	};

	const expected = [...model.uv, ...model.uv2];
	assert.deepEqual(get_layers(build_model_geometry(model, skin).vertex_data), expected);
	assert.deepEqual(await get_preview_layers(M2RendererGL, renderer => renderer.loadSkin(0)), expected);
	assert.deepEqual(await get_preview_layers(M2LegacyRendererGL, renderer => renderer.loadSkin(0)), expected);
	assert.deepEqual(await get_preview_layers(M3RendererGL, renderer => renderer.loadLOD(0)), expected);
});

test('aliases of animations which lead nowhere are not followed', async () => {
	const alias = aliasNext => ({ id: 0, variationIndex: 0, flags: 0x40, aliasNext });
	const animation = { id: 0, variationIndex: 0, flags: 0x20, aliasNext: 0 };
	const resolve = (...animations) => resolve_animation_alias(animations, 0);

	assert.equal(resolve(animation), 0);
	assert.equal(resolve(alias(2), animation, alias(1)), 1);
	assert.equal(resolve(alias(0)), 0);
	assert.equal(resolve(alias(1), alias(2), alias(1)), 2);
	assert.equal(resolve(alias(7)), 0);
	assert.equal(resolve(), 0);

	for (const Loader of [M2Loader, SKELLoader]) {
		const loader = Object.assign(Object.create(Loader.prototype), { animations: [alias(7), alias(2), animation], animFileIDs: [], animFiles: new Map() });
		await loader.loadAnims();
		assert.equal(await loader.loadAnimsForIndex(0), false);
	}
});

test('animations without any files do not stop a model from loading', async () => {
	for (const Loader of [M2Loader, SKELLoader]) {
		const loader = Object.assign(Object.create(Loader.prototype), { animations: [{ id: 66, variationIndex: 0, flags: 0x81, aliasNext: 0 }], animFiles: new Map() });
		await loader.loadAnims();
		assert.equal(await loader.loadAnimsForIndex(0), false);
		assert.equal(loader.animFiles.size, 0);
	}
});

test('zones have their own light, which replaces the one below', () => {
	const [blue, green, red, white, grey] = [0x0000FF, 0x00FF00, 0xFF0000, 0xFFFFFF, 0x808080];
	const get_light = (GameCoords, ContinentID, param, GameFalloffStart = 0, GameFalloffEnd = 0) => ({ GameCoords, ContinentID, GameFalloffStart, GameFalloffEnd, LightParamsID: [param, 0] });
	const get_data = RiverCloseColor => [{ Time: 0, RiverCloseColor, OceanCloseColor: RiverCloseColor, AmbientColor: grey, FogEnd: 0, FogDensity: 4 }];

	const provider = new FogDataProvider(5);
	const data = new Map([[1, get_data(blue)], [2, get_data(green)], [3, get_data(red)], [4, get_data(white)]]);
	provider._light_data_table = { getRelationRows: id => data.get(id) ?? [] };

	// the zone uses a light of another map, and has further ones for certain players and without any data.
	provider._index_lights({ rows: new Map([
		[1, get_light([0, 0, 0], 5, 1)],
		[2, get_light([0, 0, 0], 6, 2)],
		[3, get_light([1500, 0, 100], 5, 3, 50, 150)],
		[4, get_light([9000, 9000, 0], 5, 4, 1, 2)],
		[5, get_light([9000, 9000, 0], 5, 99, 1, 2)]
	]) });

	const zone = { MapID: 5, Zmin: -64000, Zmax: 64000 };
	const get_points = ([x, y], size) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([dx, dy], PointOrder) => ({ Pos: [x + dx * size, y + dy * size], PointOrder }));
	provider._index_zone_lights(
		{ rows: new Map([[7, { ...zone, LightID: 2 }], [8, { ...zone, LightID: 4, PlayerConditionID: 1 }], [9, { ...zone, LightID: 5 }]]) },
		{ getRelationRows: id => id === 8 ? get_points([1800, 0], 120) : get_points([1500, 0], 500) }
	);
	provider._loaded = true;

	// the viewer has the Y axis of the game first, then the height.
	const get_colors = (x, y, height = 100) => {
		provider.update([y, height, x]);
		assert.deepEqual([...provider.light_uniforms.ambient_color].map(value => Math.round(value * 255)), [128, 128, 128]);
		assert.deepEqual(provider.liquid_colors.close_river_color, provider.liquid_colors.close_ocean_color);
		return [...provider.liquid_colors.close_river_color].map(value => Math.round(value * 100));
	};

	assert.deepEqual(get_colors(0, 1500), [0, 0, 100]);
	assert.deepEqual(get_colors(1800, 0), [0, 100, 0]);
	assert.deepEqual(get_colors(2000, 0), [0, 50, 50]);
	assert.deepEqual(get_colors(1500, 0), [100, 0, 0]);
	assert.deepEqual(get_colors(1500, 0, 200), [50, 50, 0]);
	assert.deepEqual(get_colors(1500, 0, 300), [0, 100, 0]);

	// this distance is not set, rather than being 0.
	assert.ok(provider.fog_uniforms.density_params[1] > 10000);
});

test('liquids are what the tables say, even if tiles load before them', () => {
	const rows = {
		4: { SoundBank: 3, MaterialID: 2, Flags: 322, Color: [0, 0, 0] },
		5: { SoundBank: 0, MaterialID: 1, Flags: 15, Color: [0, 0, 0] },
		15: { SoundBank: 2, MaterialID: 2, Flags: 120, Color: [0, 0, 0] },
		21: { SoundBank: 3, MaterialID: 2, Flags: 322, Color: [0, 0, 0] },
		809: { SoundBank: 0, MaterialID: 10, Flags: 8, Color: [0xFF336699 | 0, 0, 0] }
	};
	const create = state => Object.assign(Object.create(LiquidRenderer.prototype), {
		enabled: true,
		_tile_data: new Map(),
		_waiting_tiles: new Map(),
		_liquid_type_cache: new Map(),
		_texture_load_queue: [],
		_texture_loading: new Set(),
		_build_liquid_geometry: () => ({ vertex_data: new ArrayBuffer(0), index_data: [], index_count: 0, bounds_min: [0, 0, 0], bounds_max: [1, 1, 1] }),
		_upload_liquid_vao: () => ({ dispose() {} }),
		...state
	});
	const load = (renderer, key, ...types) => renderer.on_tile_loaded(key, [{ instances: types.map(liquidType => ({ liquidType, liquidObject: 0 })) }], [[0, 0, 0]]);
	const get_liquids = (renderer, key) => renderer._tile_data.get(key).batches.map(({ info }) => [info.flags, ...[...info.color].map(value => Math.round(value * 10))]);

	const renderer = create();
	load(renderer, 'a', 5, 4, 15, 21, 809);
	load(renderer, 'b', 5);
	load(renderer, 'c', 5);
	renderer.update();
	assert.equal(renderer.instance_count, 0);

	renderer.on_tile_unloaded('b');
	Object.assign(renderer, { _db_loaded: true, _liquid_type_db: { getRow: id => rows[id] } });
	renderer.set_enabled(false);
	renderer.update();
	assert.equal(renderer.instance_count, 0);

	renderer.set_enabled(true);
	for (let i = 0; i < 3; i++)
		renderer.update();

	assert.deepEqual([...renderer._tile_data.keys()], ['a', 'c']);
	assert.deepEqual(get_liquids(renderer, 'a'), [[15, 0, 2, 5], [322, 2, 5, 1], [120, 6, 2, 0], [322, 2, 5, 1], [8, 2, 4, 6]]);
	assert.deepEqual(get_liquids(renderer, 'c'), [[15, 0, 2, 5]]);

	// without the tables, the basic types are still known.
	const fallback = create({ _db_failed: true });
	load(fallback, 'a', 1, 2, 3, 4, 5);
	fallback.update();
	assert.deepEqual(get_liquids(fallback, 'a').map(([, ...color]) => color), [[0, 2, 5], [0, 1, 4], [6, 2, 0], [2, 5, 1], [0, 2, 5]]);
});

test('liquids of a tile are drawn together, but only where they are in view', () => {
	const uploads = [];
	const renderer = Object.assign(Object.create(LiquidRenderer.prototype), {
		_tile_data: new Map(),
		_liquid_type_cache: new Map(),
		_texture_load_queue: [],
		_texture_loading: new Set(),
		_db_failed: true,
		_upload_liquid_vao(geo) {
			uploads.push(geo);
			return { dispose() {} };
		}
	});

	// a row of chunks along one axis, where every third one has lava instead of water.
	const CHUNKS = 200;
	const get_chunk = i => {
		const [width, height] = [1 + i % 8, 1 + i % 5];
		const size = (width + 1) * (height + 1);
		return { liquidType: i % 3 === 0 ? 3 : 1, liquidObject: 0, width, height, xOffset: 0, yOffset: 0, vertexData: { height: new Array(size).fill(i) } };
	};

	const chunks = Array.from({ length: CHUNKS }, (e, i) => ({ instances: [get_chunk(i)] }));
	const positions = chunks.map((e, i) => [i * 40, 0, 0]);
	renderer._build_tile('tile', chunks, positions);

	const tile = renderer._tile_data.get('tile');
	assert.equal(renderer.instance_count, CHUNKS);
	assert.equal(tile.batches.length, 2);

	// position of each corner of each triangle, which is what ends up on the screen.
	const get_corners = ({ vertex_data, index_data }, start, end) => {
		const values = new Float32Array(vertex_data.buffer ?? vertex_data);
		return Array.from(index_data.subarray(start, end), i => [...values.subarray(i * 6, i * 6 + 6)]);
	};

	const lava = chunks.filter((e, i) => i % 3 === 0), water = chunks.filter((e, i) => i % 3 !== 0);
	for (const [index, expected] of [lava, water].entries()) {
		const { offsets } = tile.batches[index];
		assert.equal(offsets.length, expected.length + 1);

		for (const [i, chunk] of expected.entries()) {
			const alone = renderer._build_liquid_geometry(chunk.instances[0], positions[chunks.indexOf(chunk)]);
			assert.deepEqual(get_corners(uploads[index], offsets[i], offsets[i + 1]), get_corners(alone, 0, alone.index_count));
		}
	}

	// a plane which only lets through what is at the start of the row, and then one for the end of it.
	const get_ranges = (z, limit) => renderer._get_visible_ranges(Float32Array.from([0, 0, z, limit, ...new Array(20).fill(0).map((e, i) => i % 4 === 3 ? 1 : 0)]), tile.bounds, tile.batches[1]);
	const { offsets } = tile.batches[1];
	const start = get_ranges(-1, 10 * 40 + 1);
	assert.equal(start.length, 1);
	assert.equal(start[0].start, 0);
	assert.ok(start[0].count >= 6 && start[0].count <= 8);
	assert.equal(start[0].end, offsets[start[0].count]);

	const end = get_ranges(1, -(190 * 40 + 1));
	assert.equal(end.length, 1);
	assert.equal(end[0].end, offsets.at(-1));
	assert.deepEqual(get_ranges(1, -1e6), []);
});

test('indices of liquids which are drawn together do not overflow', () => {
	const uploads = [];
	const renderer = Object.assign(Object.create(LiquidRenderer.prototype), { _upload_liquid_vao: geo => uploads.push(geo) });
	const get_instance = (info, vertices) => ({ info, geo: { vertex_data: new ArrayBuffer(vertices * 24), index_data: Uint16Array.of(0, 1, vertices - 1), index_count: 3 } });

	const [water, lava] = [{}, {}];
	const instances = [...Array.from({ length: 1000 }, () => get_instance(water, 81)), get_instance(lava, 4)];
	const batches = renderer._create_batches(instances);

	assert.deepEqual(batches.map(({ info, first, offsets }) => [info === water, first, offsets.length - 1]), [[true, 0, 809], [true, 809, 191], [false, 1000, 1]]);
	for (const { vertex_data, index_data } of uploads) {
		assert.ok(vertex_data.byteLength / 24 <= 65535);
		assert.equal(Math.max(...index_data), vertex_data.byteLength / 24 - 1);
	}
});

test('objects are described with the axes of the game', () => {
	// a flag on the ground of Goldshire, which is at -9460, 62, 56 in the game
	const { MAP_COORD_BASE } = require_source('constants').GAME;
	const position = [MAP_COORD_BASE - 62, 56, MAP_COORD_BASE + 9460];
	const box = { min: [-1, 0, -2], max: [1, 5, 1] };

	// 180 degrees in the file is north, and it turns towards the west from there
	for (const [rotation, expected, orientation] of [
		[[0, 180, 0], [0, 0, 0], 0],
		[[0, 270, 0], [0, 0, 90], Math.PI / 2],
		[[0, 90, 0], [0, 0, -90], Math.PI * 1.5],
		[[10, 200, 30], [30, 10, 20], Math.PI / 9]
	]) {
		const details = get_object_details(get_placement_matrix(position, rotation, 2048), box);
		const is_close = (a, b) => a.every((value, i) => Math.abs(value - b[i]) < 0.01);
		assert.ok(is_close(details.position, [-9460, 62, 56]), String(details.position));
		assert.ok(is_close(details.rotation, expected), String(details.rotation));
		assert.ok(is_close([details.orientation, details.scale], [orientation, 2]));
		assert.ok(is_close(details.size, [4, 6, 10]));
	}

	assert.deepEqual(describe_object(get_placement_matrix(position, [0, 270, 0], 1024), box), [
		{ label: 'Position', value: 'X: -9460.00 Y: 62.00 Z: 56.00' },
		{ label: 'Rotation', value: 'X: 0.0° Y: 0.0° Z: 90.0° (orientation 1.571)' },
		{ label: 'Scale', value: '1.000' },
		{ label: 'Size', value: '2.00 × 3.00 × 5.00 yards' }
	]);
});
