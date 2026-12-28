/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// Pictures for choosing between models and textures. How they look can only be tested in the app.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { require_source, start } = require('./headless');

const ApiError = require_source('api/api-error');
const { MAX_ITEMS, get_layout, shorten, encode_picture, create_picture } = require_source('api/pictures');
const { get_mipmap } = require_source('api/textures');
const PerspectiveCamera = require_source('3D/camera/PerspectiveCamera');
const { fit_camera_to_positions } = require_source('3D/camera/camera-fit');
const M2RendererGL = require_source('3D/renderers/M2RendererGL');
const { NO_GLOBAL_SEQUENCE } = require_source('3D/loaders/M2Generics');
const WMORendererGL = require_source('3D/renderers/WMORendererGL');
const { update_hand_grip } = require_source('3D/renderers/worn-models');
const { ATTACHMENT_ID } = require_source('wow/EquipmentSlots');

const transform = (matrix, [x, y, z, w = 1]) => [0, 1, 2, 3].map(i => matrix[i] * x + matrix[i + 4] * y + matrix[i + 8] * z + matrix[i + 12] * w);

const accept_all = known => new Proxy(known, { get: (target, key) => target[key] ?? (() => {}) });

test('pictures have room for all items, and are not larger than AI models can see', () => {
	assert.deepEqual([1, 2, 4, 5, 9, 16].map(count => get_layout(count).columns), [1, 2, 2, 3, 3, 4]);

	for (let count = 1; count <= MAX_ITEMS; count++) {
		const { columns, rows, size } = get_layout(count);
		assert.ok(columns * rows >= count && columns * (rows - 1) < count);
		assert.ok(size >= 350);
		assert.ok(columns * size <= 1536 && rows * (size + 28) <= 1536, count + ' items');
	}
});

test('names which are too long keep their start and end', () => {
	const fits = length => text => [...text].length <= length;
	assert.equal(shorten('murloc.m2', fits(9)), 'murloc.m2');
	assert.equal(shorten('7an_treeleaves_01.blp', fits(12)), '7an_tr…1.blp');
	assert.equal(shorten('😀😀😀😀😀😀', fits(3)), '😀…😀');
	assert.equal(shorten('murloc', () => false), 'm…c');
});

test('the quality of a picture is only reduced if it is too large to send', () => {
	const encode = factor => encode_picture(quality => String(quality).padEnd(Math.round(quality * factor), ' ')).trim();
	assert.equal(encode(1000), '0.9');
	assert.equal(encode(1100 * 1024), '0.8');
	assert.equal(encode(100 * 1024 * 1024), '0.5');
});

test('textures are not read in a larger size than needed', () => {
	assert.equal(get_mipmap({ width: 1024, height: 1024, mapCount: 11 }, 356), 1);
	assert.equal(get_mipmap({ width: 1024, height: 256, mapCount: 11 }, 256), 2);
	assert.equal(get_mipmap({ width: 1024, height: 1, mapCount: 11 }, 256), 0);
	assert.equal(get_mipmap({ width: 64, height: 64, mapCount: 7 }, 356), 0);
	assert.equal(get_mipmap({ width: 2048, height: 2048, mapCount: 1 }, 356), 0);
});

test('models are as large as possible in a picture', () => {
	const shapes = {
		wide: [[-50, 0, 0, 50, 1, 2]],
		tall: [[0, 0, 0, 1, 90, 1]],
		'far away, in two parts': [[1000, 5, -300, 1001, 7, -300], [1002, 5, -302]],
		tiny: [[0, 0, 0, 0.001, 0.002, 0]]
	};

	for (const [name, positions] of Object.entries(shapes)) {
		const camera = new PerspectiveCamera(35, 1, 1, 100);
		assert.ok(fit_camera_to_positions(positions, camera), name);

		const points = positions.flat().flatMap((_, i, list) => i % 3 === 0 ? [list.slice(i, i + 3)] : []).map(point => {
			const [x, y, z, w] = transform(camera.projection_matrix, transform(camera.view_matrix, point));
			assert.ok(w > 0 && Math.abs(z) < w, name + ' is neither too close nor too far away');
			return [x / w, y / w];
		});

		// the margin is left empty on both sides, but not more than this in at least one direction.
		const extents = [0, 1].map(axis => [Math.min(...points.map(point => point[axis])), Math.max(...points.map(point => point[axis]))]);
		assert.ok(extents.flat().every(value => Math.abs(value) < 0.9 + 1e-3), name + ' ' + extents);
		assert.ok(extents.some(([min, max]) => Math.abs(min + 0.9) < 1e-3 && Math.abs(max - 0.9) < 1e-3), name + ' ' + extents);
	}

	const camera = new PerspectiveCamera(35, 1, 1, 100);
	assert.equal(fit_camera_to_positions([], camera), false);
	assert.equal(fit_camera_to_positions([[]], camera), false);
	assert.equal(fit_camera_to_positions([[1, 2, 3]], camera), false);
});

test('parts of buildings which are never visible do not make them smaller', async () => {
	const renderer = Object.create(WMORendererGL.prototype);
	const vertices = [0, 1, 2, 3, 4].flatMap(i => [i, i * 10, -i]);

	renderer.wmo = { getGroup: async () => ({ vertices, indices: [0, 1, 2, 2, 1, 0, 3, 3, 4] }) };
	renderer.groups = [
		{ index: 0, visible: true, draw_calls: [{ start: 0, count: 3 }, { start: 3, count: 3 }] },
		{ index: 1, visible: false, draw_calls: [{ start: 0, count: 9 }] },
		{ index: 2, visible: true, draw_calls: [{ start: 6, count: 3 }] }
	];

	assert.deepEqual(await renderer.getVisiblePositions(), [vertices.slice(0, 9), vertices.slice(9)]);
});

test('textures are only reported as missing if this can be seen', () => {
	const create = (call, { types = [1, 2, 9], loaded = [], opacity = 1, displays } = {}) => Object.assign(Object.create(M2RendererGL.prototype), {
		m2: { textureTypes: types },
		textures: new Map(loaded.map(index => [index, {}])),
		effects: { get_opacity: () => opacity },
		replaceable_textures: displays,
		draw_calls: [{ visible: true, count: 300, blend_mode: 0, texture_count: 1, tex_indices: [0, null, null, null], shine_texture: -1, ...call }]
	});

	const is_missing = (...args) => create(...args).hasMissingTextures();
	assert.ok(is_missing({}));
	assert.ok(!is_missing({}, { loaded: [0] }));
	assert.ok(!is_missing({ visible: false }));
	assert.ok(!is_missing({}, { opacity: 0 }));

	// models without any texture are not meant to have one.
	assert.ok(!is_missing({ tex_indices: [null, null, null, null] }));

	// all layers count, except for a shine.
	const layers = { texture_count: 2, tex_indices: [0, 1, null, null] };
	assert.ok(is_missing(layers, { loaded: [0] }));
	assert.ok(!is_missing({ ...layers, shine_texture: 1 }, { loaded: [0] }));

	// glows of other variants are not drawn.
	const glow = { blend_mode: 4, tex_indices: [1, null, null, null] };
	assert.ok(is_missing(glow));
	assert.ok(!is_missing(glow, { displays: [] }));

	// inside of heads.
	const jewelry = { tex_indices: [2, null, null, null] };
	assert.ok(is_missing(jewelry));
	assert.ok(!is_missing({ ...jewelry, count: 6 }));
	assert.ok(is_missing({ count: 6 }));
});

test('hands are only closed around what is held in them', () => {
	const get_grip = slots => {
		const grip = [];
		const equipment = new Map(Object.entries(slots).map(([slot, ids]) => [Number(slot), { renderers: ids.map(attachment_id => ({ attachment_id })) }]));
		update_hand_grip({ setHandGrip: (right, left) => grip.push(right, left) }, equipment);
		return grip;
	};

	const { HAND_LEFT, HAND_RIGHT, SHIELD } = ATTACHMENT_ID;
	assert.deepEqual(get_grip({}), [false, false]);
	assert.deepEqual(get_grip({ 16: [], 17: [] }), [false, false]);
	assert.deepEqual(get_grip({ 16: [HAND_RIGHT] }), [true, false]);
	assert.deepEqual(get_grip({ 16: [HAND_RIGHT], 17: [HAND_LEFT] }), [true, true]);
	assert.deepEqual(get_grip({ 16: [HAND_RIGHT], 17: [SHIELD] }), [true, false]);

	// a bow
	assert.deepEqual(get_grip({ 16: [HAND_LEFT] }), [false, true]);

	// models of old versions can't close their hands.
	update_hand_grip({}, new Map());
});

test('hands close around weapons no matter when they load, and which skeleton has the animation', async () => {
	const STAND = 0, HANDS_CLOSED = 15, RIGHT_FINGER = 8, LEFT_FINGER = 13;
	const bent = angle => [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)];
	const none = { timestamps: [], values: [] };

	/**
	 * @param {Object<number, number>} angles - of the fingers, by ID of the animation
	 * @returns {object} skeleton with one finger for each hand
	 */
	const create_skeleton = angles => ({
		globalLoops: [],
		animations: Object.keys(angles).map(id => ({ id: Number(id), variationIndex: 0, duration: 1000 })),
		bones: [RIGHT_FINGER, LEFT_FINGER].map(boneID => ({
			boneID,
			parentBone: -1,
			pivot: [0, 0, 0],
			translation: none,
			scale: none,
			rotation: { timestamps: Object.keys(angles).map(() => [0]), values: Object.values(angles).map(angle => [bent(angle)]) }
		}))
	});

	const create_renderer = async (m2, childSkelLoader) => {
		const renderer = Object.assign(new M2RendererGL(null, accept_all({ gl: accept_all({}) })), { m2, childSkelLoader, effects: accept_all({}), bone_matrices: new Float32Array(32) });
		await renderer._create_skeleton();
		return renderer;
	};

	const get_angles = ({ bone_matrices }) => [0, 16].map(offset => Number(Math.atan2(bone_matrices[offset + 1], bone_matrices[offset]).toFixed(3)));
	const model = create_skeleton({ [STAND]: 0.25, [HANDS_CLOSED]: 1.5 });

	// without an animation, the pose is only calculated once.
	const resting = await create_renderer(model);
	resting.stopAnimation();
	assert.deepEqual(get_angles(resting), [0.25, 0.25]);

	resting.setHandGrip(true, false);
	assert.deepEqual(get_angles(resting), [1.5, 0.25]);
	resting.setHandGrip(false, true);
	assert.deepEqual(get_angles(resting), [0.25, 1.5]);

	// models which were never posed stay as they are.
	const unposed = await create_renderer(model);
	unposed.bone_matrices.fill(7);
	unposed.setHandGrip(true, true);
	assert.ok(unposed.bone_matrices.every(value => value === 7));

	// allied races have some animations of their own, with other indices.
	const allied = await create_renderer(model, create_skeleton({ 4: 0.75, [STAND]: 0.5, 5: 1 }));
	allied.stopAnimation();
	assert.deepEqual(get_angles(allied), [0.5, 0.5]);

	allied.setHandGrip(true, false);
	await allied.playAnimation(0);
	allied.updateAnimation(0);
	assert.deepEqual(get_angles(allied), [1.5, 0.5]);
});

test('bones can loop on their own while an animation plays', async () => {
	const track = (globalSeq, ...lists) => ({ globalSeq, timestamps: lists.map(({ length }) => Array.from({ length }, (e, i) => i * 100)), values: lists });
	const none = track(NO_GLOBAL_SEQUENCE);
	const create_bone = (translation, scale = none) => ({ boneID: -1, parentBone: -1, pivot: [0, 0, 0], translation, rotation: none, scale });
	const create_skeleton = (globalLoops, ...bones) => ({ globalLoops, animations: [4, 0].map(id => ({ id, variationIndex: 0, duration: 1000 })), bones });
	const animated = track(NO_GLOBAL_SEQUENCE, [[1, 0, 0]], [[2, 0, 0]]);

	const m2 = create_skeleton([0, 100],
		create_bone(track(0, [[5, 0, 0]]), track(0, [[3, 3, 3]])),
		create_bone(track(1, [[0, 0, 0], [8, 0, 0]])),
		create_bone(animated)
	);

	const create_renderer = async (childSkelLoader) => {
		const renderer = Object.assign(new M2RendererGL(null, accept_all({ gl: accept_all({}) })), { m2, childSkelLoader, effects: accept_all({}), bone_matrices: new Float32Array(48) });
		await renderer._create_skeleton();
		return renderer;
	};

	const get_positions = ({ bone_matrices }) => [12, 28, 44].map(offset => bone_matrices[offset]);
	const renderer = await create_renderer();
	await renderer.playAnimation(1);
	renderer.updateAnimation(0.025);
	assert.deepEqual(get_positions(renderer), [5, 2, 2]);
	assert.equal(renderer.bone_matrices[0], 3);

	// loops go on from their own start, and those which have no length stand still.
	renderer.updateAnimation(0.125);
	assert.deepEqual(get_positions(renderer).map(Math.round), [5, 4, 2]);

	// without an animation they stand, which is not their first one.
	renderer.stopAnimation();
	assert.deepEqual(get_positions(renderer), [5, 0, 2]);

	// loops of allied races replace others, but never what is part of an animation.
	const loop = create_bone(track(0, [[7, 0, 0]]));
	const allied = await create_renderer(create_skeleton([0], loop, create_bone(none), loop));
	await allied.playAnimation(1);
	allied.updateAnimation(0.05);
	assert.equal(allied.bone_matrices[12], 7);
	assert.equal(allied.bone_matrices[28], 4);
});

test('pictures need the application', async () => {
	await assert.rejects(create_picture(['a'], () => ({}), {}, () => assert.fail()), { code: 'GPU_REQUIRED' });
});

test('items which cannot be drawn do not affect the others', async t => {
	start('');

	const names = [], drawn = [];
	const context_2d = accept_all({
		measureText: text => ({ width: text.length }),
		fillText: text => names.push(text),
		drawImage: image => drawn.push(image)
	});

	const gl = accept_all({ isContextLost: () => false, getParameter: () => 1, getExtension: () => null, getSupportedExtensions: () => [] });
	globalThis.document = { createElement: () => ({ getContext: type => type === '2d' ? context_2d : gl, toDataURL: () => 'data:image/jpeg;base64,YWJj' }) };
	t.after(() => delete globalThis.document);

	const controller = new AbortController();
	const progress = [];
	const context = { signal: controller.signal, on_progress: ({ message, current, total }) => progress.push([message, current, total].join()) };
	const recorder = require_source('export-recorder');

	const draw = async item => {
		if (item === 'cancel')
			controller.abort();

		if (item === 'unknown')
			throw new ApiError('NOT_FOUND', 'There is no unknown.');

		if (item === 'warning')
			recorder.warn('Something is %s.', 'odd');

		return { image: { width: 20, height: 10 }, name: item + '.m2', details: { file: 'creature/' + item } };
	};

	const get_reference = model => ({ model });
	const only_failed = await create_picture(['unknown'], get_reference, context, draw);
	assert.deepEqual(JSON.parse(JSON.stringify(only_failed)), {
		failed: 1,
		is_cancelled: false,
		results: [{ number: 1, model: 'unknown', ok: false, error: { code: 'NOT_FOUND', message: 'There is no unknown.' } }]
	});

	names.length = progress.length = 0;
	const { image, ...report } = await create_picture(['a', 'unknown', 'warning', 'cancel', 'b'], get_reference, context, draw);
	assert.deepEqual(image, { type: 'image/jpeg', data: 'YWJj' });
	assert.equal(drawn.length, 3);
	assert.deepEqual(names, ['1. a.m2', '2. unknown', '3. warning.m2', '4. cancel.m2']);
	assert.deepEqual(progress, ['a,1,5', 'unknown,2,5', 'warning,3,5', 'cancel,4,5']);
	assert.deepEqual([report.failed, report.is_cancelled], [1, true]);
	assert.deepEqual(report.results.map(({ number, model, ok, file, warnings }) => ({ number, model, ok, file, warnings })), [
		{ number: 1, model: 'a', ok: true, file: 'creature/a', warnings: undefined },
		{ number: 2, model: 'unknown', ok: false, file: undefined, warnings: undefined },
		{ number: 3, model: 'warning', ok: true, file: 'creature/warning', warnings: ['Something is odd.'] },
		{ number: 4, model: 'cancel', ok: true, file: 'creature/cancel', warnings: undefined }
	]);
});
