/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, require_source, start } = require('./headless');

const M2Effects = require_source('3D/M2Effects');
const M2Loader = require_source('3D/loaders/M2Loader');
const FrameState = require_source('3D/renderers/FrameState');
const M2RendererGL = require_source('3D/renderers/M2RendererGL');
const WMORendererGL = require_source('3D/renderers/WMORendererGL');
const { PIXEL_SHADER_IDS, SHINE_TEXTURES } = require_source('3D/M2Shaders');
const ModelViewer = require_source('components/model-viewer-gl');
const { generateUVLayerDataURL } = require_source('ui/uv-drawer');

const read_shader = name => fs.readFileSync(path.join(ROOT, 'src', 'shaders', name), 'utf8').replaceAll('\r', '');
const accept_all = known => new Proxy(known, { get: (target, key) => target[key] ?? (() => {}) });

test('UV lines are drawn on the part of the texture which the model uses', t => {
	const points = [];
	const draw = (x, y) => points.push([x, y]);
	const canvas = {
		getContext: () => ({ beginPath() {}, moveTo: draw, lineTo: draw, stroke() {} }),
		toDataURL: () => 'data:' + canvas.width + 'x' + canvas.height
	};

	globalThis.document = { createElement: () => canvas };
	t.after(() => delete globalThis.document);

	// the origin of both is in the top left corner, so this is close to the top
	const uv = [0, 0.125, 0.5, 0.125, 0.5, 0.25];
	assert.equal(generateUVLayerDataURL(uv, 256, 128, [0, 1, 2]), 'data:256x128');
	assert.deepEqual(points, [[0, 16], [128, 16], [128, 32], [0, 16]]);
});

test('previews show the shine of models as strong as it is, and none if its texture is missing', async () => {
	start('').view.config.modelViewerWireframe = false;

	// each part has a weight for the opacity, followed by one for each further texture.
	const unit = { textureCount: 2, colorIndex: 0xFFFF, materialIndex: 0, textureTransformComboIndex: 0 };
	const skin = {
		triangles: [0, 0, 0],
		indices: [0],
		subMeshes: [0, 1, 2].map(() => ({ submeshID: 0, triangleStart: 0, triangleCount: 3 })),
		textureUnits: [
			{ ...unit, skinSectionIndex: 0, priority: 0, shaderID: 0x8003, textureCount: 3, textureComboIndex: 0, textureWeightComboIndex: 0 },
			{ ...unit, skinSectionIndex: 1, priority: 1, shaderID: 0x8001, textureComboIndex: 2, textureWeightComboIndex: 9 },
			{ ...unit, skinSectionIndex: 2, priority: 2, shaderID: 0x8000, textureComboIndex: 2, textureWeightComboIndex: 9 }
		]
	};

	const drawn = [];
	const bound = [];
	const get_texture = name => ({ bind: slot => bound[slot] = name });
	const uniforms = {};
	const gl = accept_all({ drawElements: () => drawn.push({ opacity: uniforms.u_mesh_color[3], weights: uniforms.u_tex_sample_alpha, textures: [...bound] }) });
	const set_uniform = (name, ...values) => uniforms[name] = values;

	const m2 = {
		vertices: [1, 2, 3],
		normals: [0, 1, 0],
		uv: [0, 0],
		uv2: [0, 0],
		boneIndices: [0, 0, 0, 0],
		boneWeights: [255, 0, 0, 0],
		getSkin: () => skin,
		colors: [],
		materials: [{ blendingMode: 0, flags: 0 }],
		textureTypes: [0, 0, 0, 0],
		textureCombos: [0, 1, 2, 3],
		textureTransforms: [],
		textureTransformsLookup: [],
		textureWeights: [{}, {}, {}],
		transparencyLookup: [1, 0, 2]
	};

	const renderer = Object.assign(Object.create(M2RendererGL.prototype), {
		gl,
		ctx: accept_all({ gl }),
		shader: accept_all({ set_uniform_3f: set_uniform, set_uniform_4f: set_uniform }),
		m2,
		effects: Object.assign(new M2Effects(m2), { tex_weights: [0.25, 0.75, 0.5] }),
		textures: new Map([[0, get_texture('metal')], [1, get_texture('sky')], [2, get_texture('glow')]]),
		material_props: new Map(),
		vaos: [],
		buffers: [],
		draw_calls: [],
		ubos: [],
		default_texture: get_texture('missing'),
		no_shine_texture: get_texture('none'),
		_create_skeleton() {},
		_create_bones_ubo() {}
	});

	await renderer.loadSkin(0);
	renderer.ubos = [{ ubo: accept_all({}), offsets: [0] }];
	renderer.render(new Float32Array(16), new Float32Array(16));

	assert.deepEqual(drawn, [
		{ opacity: 0.75, weights: [0.75, 0.25, 0.5], textures: ['metal', 'sky', 'glow', 'missing'] },
		{ opacity: 1, weights: [1, 1, 1], textures: ['glow', 'none', 'missing', 'missing'] },
		{ opacity: 1, weights: [1, 1, 1], textures: ['glow', 'missing', 'missing', 'missing'] }
	]);
});

test('the shaders of previews and maps add the shine of the textures which are known to have it', () => {
	const shine = {};
	for (const [, id, body] of read_shader('m2_material.inc.glsl').matchAll(/\t\tcase (\d+):([^]*?)\n\t\t\tbreak;/g)) {
		const texture = body.match(/material\.specular = tex(\d)/)?.[1];

		// the first texture is also the color of the surface.
		if (texture > 1)
			shine[id] = texture - 1;
	}

	assert.equal(shine[PIXEL_SHADER_IDS.Combiners_Opaque_AddAlpha], 1);
	assert.deepEqual({ ...SHINE_TEXTURES }, shine);

	for (const name of ['m2.fragment.shader', 'mpv_m2.fragment.shader'])
		assert.match(read_shader(name), /^\t[^/\n]*\+ material\.specular;$/m, name);
});

test('models which are part of another show their tint and glow, but keep their pose', async t => {
	const get_track = (timestamps, values, globalSeq = 0xFFFF) => ({ interpolation: 1, globalSeq, timestamps, values });
	const model = {
		vertices: [],
		textureTransforms: [],
		globalLoops: [400],

		// the glow has its own loop, everything else is part of the second animation, which is the idle one.
		animations: [{ id: 4, duration: 100, flags: 0x20 }, { id: 0, duration: 1000, flags: 0x20 }],
		colors: [{ color: get_track([[0], [0]], [[[1, 0, 0]], [[0, 1, 0]]]), alpha: get_track([[0], [0, 1000]], [[32767], [0, 32768]]) }],
		textureWeights: [get_track([[0, 200]], [[0, 32768]], 0)]
	};

	t.mock.method(M2RendererGL, 'load_shaders', () => {});
	t.mock.method(M2RendererGL.prototype, '_create_default_textures', () => {});
	t.mock.method(M2RendererGL.prototype, '_load_textures', async () => {});

	const load = async properties => {
		t.mock.method(M2Loader.prototype, 'load', async function() { Object.assign(this, model, properties); });
		const renderer = new M2RendererGL({}, { gl: {} });
		await renderer.load();
		return renderer;
	};

	const renderer = await load();
	const pose = t.mock.method(renderer, '_update_bone_matrices', () => {});
	const get_state = () => [...renderer.effects.tints, ...renderer.effects.tex_weights];
	assert.deepEqual(get_state(), [0, 1, 0, 0, 0]);

	renderer.updateEffects(0.5);
	assert.deepEqual(get_state(), [0, 1, 0, 0.5, 0.5]);

	renderer.updateEffects(0.75);
	assert.deepEqual(get_state(), [0, 1, 0, 0.25, 0.25]);

	// exports use the original pose of models that do not play an animation.
	assert.equal(renderer.current_animation, null);
	assert.equal(pose.mock.callCount(), 0);

	assert.deepEqual([...(await load({ animations: [] })).effects.tints], [1, 1, 1, 1]);
});

test('effects of worn items move along with the character, and those of buildings once for each model', t => {
	const core = start('');
	Object.assign(core.view.config, { modelViewerShowGrid: false, chrShowBackground: false });
	core.view.modelViewerRotationSpeed = 0;

	const steps = [];
	const get_worn = name => ({ render: () => steps.push(name), updateEffects: delta => steps.push(Math.round(delta * 1000)), setTransformMatrix() {} });
	const equipment = new Map([[1, { renderers: [{ renderer: get_worn('helmet') }] }]]);
	const collections = new Map([[5, { renderers: [get_worn('robe')] }]]);
	const skinned = new Map([[7, { renderer: get_worn('horns') }]]);
	const character = { current_animation: 0, animation_paused: false, model_matrix: [], render() {} };
	const view = {
		...ModelViewer.methods,
		frame_state: new FrameState(),
		isRendering: true,
		camera: {},
		controls: { update() {} },
		gl_context: { set_clear_color() {}, clear() {} },
		context: {
			useCharacterControls: true,
			getActiveRenderer: () => character,
			getEquipmentRenderers: () => equipment,
			getCollectionRenderers: () => collections,
			getSkinnedRenderers: () => skinned
		}
	};

	let time = 0;
	t.mock.method(performance, 'now', () => time);
	globalThis.requestAnimationFrame = () => {};
	t.after(() => delete globalThis.requestAnimationFrame);

	const get_steps = properties => {
		Object.assign(character, properties);
		steps.length = 0;
		time += 20;
		view.render();
		return [...steps];
	};

	get_steps();
	assert.deepEqual(get_steps(), [20, 'helmet', 20, 'robe', 20, 'horns']);
	assert.deepEqual(get_steps({ animation_paused: true }), [0, 'helmet', 0, 'robe', 0, 'horns']);

	// nothing looks different from here on, until there is a reason to draw it again.
	assert.deepEqual(get_steps(), []);
	assert.deepEqual(get_steps({ animation_paused: false, current_animation: null }), []);
	view.frame_state.reset();
	assert.deepEqual(get_steps(), [0, 'helmet', 0, 'robe', 0, 'horns']);
	assert.deepEqual(get_steps({ current_animation: 0 }), [20, 'helmet', 20, 'robe', 20, 'horns']);

	// several lamps with the same model
	const lamp = get_worn('lamp');
	const set = { visible: true, renderers: [{ renderer: lamp }, { renderer: lamp }] };
	steps.length = 0;
	WMORendererGL.prototype.updateAnimation.call({ doodadSets: [set], m2_renderers: new Map([[1, lamp]]) }, 0.02);
	assert.deepEqual(steps, [20]);
});
