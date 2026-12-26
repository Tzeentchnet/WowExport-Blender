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

const M2RendererGL = require_source('3D/renderers/M2RendererGL');
const { PIXEL_SHADER_IDS, SHINE_TEXTURES } = require_source('3D/M2Shaders');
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

	const renderer = Object.assign(Object.create(M2RendererGL.prototype), {
		gl,
		ctx: accept_all({ gl }),
		shader: accept_all({ set_uniform_3f: set_uniform, set_uniform_4f: set_uniform }),
		m2: {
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
		},
		tex_weights: [0.25, 0.75, 0.5],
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
