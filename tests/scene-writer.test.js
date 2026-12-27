/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const { after, test } = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { promisify } = require('util');
const { require_source, start } = require('./headless');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wow_export_scene_'));
after(() => fs.rmSync(directory, { recursive: true, force: true }));

const core = start(directory);
core.view.config.modelsExportAnimations = true;

const BufferWrapper = require_source('buffer');
const GLTFWriter = require_source('3D/writers/GLTFWriter');
const SceneWriter = require_source('3D/writers/SceneWriter');

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

const NONE = { globalSeq: 0xFFFF, interpolation: 1, timestamps: [], values: [] };
const get_track = (timestamps, values, options) => ({ ...NONE, timestamps, values, ...options });
const get_animation = (id, variationIndex = 0) => ({ id, variationIndex, duration: 1000, movespeed: 2.5, blendTimeIn: 150, blendTimeOut: 150, flags: 0x20 });

const get_triangle = x => ({ vertices: [x, 0, 0, x + 1, 0, 0, x, 1, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1], uv: [0, 0, 1, 0, 0, 1], uv2: [1, 1, 0, 1, 1, 0] });
const get_weights = bone => ({ boneIndices: Array(3).fill([bone, 0, 0, 0]).flat(), boneWeights: Array(3).fill([255, 0, 0, 0]).flat() });
const get_state = (image, extra) => ({ blend: 0, flags: 0, shader: 0, textureCount: 1, images: [image], ...extra });

/**
 * Fill a writer with a model that has something of everything.
 * @param {typeof ModelWriter} Writer
 * @param {string} name
 * @param {number} [billboard] - Flag for how one of its bones faces the camera
 * @returns {ModelWriter}
 */
const create_model = (Writer, name, billboard = 0x8) => {
	const writer = new Writer(path.join(directory, name), name);
	const body = get_triangle(0);
	writer.setVerticesArray(body.vertices);
	writer.setNormalArray(body.normals);
	writer.addUVArray(body.uv);
	writer.addUVArray(body.uv2);
	writer.setBoneIndexArray(get_weights(1).boneIndices);
	writer.setBoneWeightArray(get_weights(1).boneWeights);
	writer.setScale(1.5);

	const get_bone = (parentBone, pivot, tracks) => ({ boneID: -1, flags: 0, parentBone, boneNameCRC: 0, pivot, translation: NONE, rotation: NONE, scale: NONE, ...tracks });
	writer.setBonesArray([
		get_bone(-1, [0, 0, 0], {
			// the keyframes of Walk are not in order.
			translation: get_track([[0, 500], [1000, 0, 250]], [[[0, 0, 0], [0, 1, 0]], [[3, 0, 0], [1, 0, 0], [2, 0, 0]]]),
			scale: get_track([[0]], [[[2, 2, 2]]])
		}),
		get_bone(0, [0, 1, 0], { rotation: get_track([[], [0, 400, 800]], [[], [[0, 0, 0, 1], [0, 0, -0.6, -0.8], [0, 0, 1, 0]]], { interpolation: 0 }) }),
		get_bone(1, [1, 1, 0.5], { flags: billboard, rotation: get_track([[0, 300]], [[[0, 0, 0, 1], [0, 1, 0, 0]]], { globalSeq: 0 }) })
	]);
	writer.setGlobalLoops([300]);
	writer.setAnimations([get_animation(0), get_animation(4), get_animation(5, 1), get_animation(6)]);
	writer.setAnimationEvents([[], [{ id: '$FSD', data: 1, bone: 1, time: 500 }], [], []]);

	writer.setTextureMap(new Map([[1, { matName: 'mat_skin' }], [2, { matName: 'mat_armor.png' }]]));
	writer.setTextureBuffers(new Map([[1, new BufferWrapper(PIXEL)], [2, new BufferWrapper(PIXEL)]]));
	writer.setSurfaceTracks([{ value: 0.5, interpolation: 'LINEAR', animations: [null, null, null, { times: [0, 1], values: [0, 1] }] }]);

	writer.addMesh('Body', [0, 1, 2], 'mat_skin', get_state(0), {});
	writer.addMesh('Fade', [0, 2, 1], 'mat_skin', get_state(0, { blend: 2, opacity: [0] }), { alphaMode: 'BLEND' });

	const meshes = [{ name: '0', triangles: [0, 1, 2], matName: 'mat_armor.png', renderState: get_state(1), surface: {} }];
	writer.addEquipmentModel({ name: 'Chest_Item1', ...get_triangle(2), ...get_weights(2), meshes, attachment: null });
	writer.addEquipmentModel({ name: 'Head_Item2', ...get_triangle(4), boneIndices: null, boneWeights: null, meshes, attachment: { bone: 1, position: [0, 1.5, 0] } });

	writer.setAttachments([{ id: 11, bone: 1, position: [0, 2, 0] }, { id: 12, bone: 99, position: [0, 0, 0] }]);
	writer.setParticleEmitters([{ bone: 2, position: [1, 1, 1], info: { type: 1, rate: 10, speed: 2, gravity: [0, 0, -4], images: [1], colors: [{ time: 0, value: [1, 0.5, 0] }], opacity: [], sizes: [{ time: 0, value: [1, 2] }] } }]);
	writer.setCameras([{ type: 0, name: 'Portrait', position: [3, 1, 0], target: [0, 1, 0], near: 0.1, far: 50, fov: 0.6, aspect: 1 }]);
	return writer;
};

/**
 * Read a file like the Blender extension does.
 * @param {string} name
 * @returns {object}
 */
const read_scene = name => {
	const data = fs.readFileSync(path.join(directory, name + '.scene'));
	const start = 4 + data.readUInt32LE();
	assert.equal(start % 4, 0);

	return JSON.parse(data.toString('utf8', 4, start), (_, value) => {
		if (!Array.isArray(value?.array))
			return value;

		const [offset, size, type, width] = value.array;
		assert.equal(offset % 4, 0);
		const bytes = data.subarray(start + offset, start + offset + size);
		if (width === null)
			return bytes;

		const Type = { '<f4': Float32Array, '<i4': Int32Array, '|u1': Uint8Array }[type];
		const values = Array.from(new Type(Uint8Array.from(bytes).buffer));
		return Array.from({ length: values.length / width }, (_, i) => values.slice(i * width, (i + 1) * width));
	});
};

test('a model is described with its armor', async () => {
	await create_model(SceneWriter, 'model').write();
	const { meshes, vertices, materials, images, scale, attachments, emitters, cameras } = read_scene('model');

	assert.equal(scale, 1.5);
	assert.deepEqual(meshes.map(mesh => [mesh.name, mesh.vertices, mesh.material]), [['model_Body', 0, 0], ['model_Fade', 0, 2], ['Chest_Item1_0', 1, 1], ['Head_Item2_0', 2, 1]]);
	assert.deepEqual(meshes[1].triangles, [[0, 2, 1]]);
	assert.deepEqual(materials, [{ name: 'mat_skin', image: 0 }, { name: 'mat_armor', image: 1 }, { name: 'mat_skin_blend', image: 0 }]);
	assert.ok(images.length === 2 && images.every(({ data }) => PIXEL.equals(data)));

	// armor either has weights like the body, or follows a single bone. Both need all of their UV layers.
	assert.ok(vertices.every(({ uvs }) => uvs.length === 2));
	assert.deepEqual(vertices.map(({ weights }) => weights?.length), [3, 3, undefined]);
	assert.deepEqual(vertices.map(({ bone, position }) => [bone, position]), [[undefined, undefined], [undefined, undefined], [1, [0, 1.5, 0]]]);

	// those of bones which do not exist are left out.
	assert.deepEqual(attachments.map(({ bone, info }) => [bone, info]), [[1, 11]]);
	assert.deepEqual(emitters.map(({ bone, info }) => [bone, info.rate]), [[2, 10]]);
	assert.equal(cameras[0].name, 'model_Portrait');
});

test('keyframes are in order, and only once if they loop on their own', async () => {
	await create_model(SceneWriter, 'keyframes').write();
	const { animations, channels, loops, keyframes, bones } = read_scene('keyframes');
	const get_keyframes = (kind, first, count) => keyframes[kind].times.slice(first, first + count).map(([time], i) => [time, ...keyframes[kind].values[first + i]]);
	const find = (animation, bone, kind) => {
		const [, , , first, count, is_step] = channels.find(row => row[0] === animation && row[1] === bone && row[2] === kind);
		return { is_step, keyframes: get_keyframes(kind, first, count) };
	};

	assert.deepEqual(find(1, 0, 0), { is_step: 0, keyframes: [[0, 1, 0, 0], [0.25, 2, 0, 0], [1, 3, 0, 0]] });
	assert.equal(find(1, 1, 1).is_step, 1);

	// bones are scaled like in the first animation if an animation does not do so.
	assert.deepEqual(find(1, 0, 2).keyframes, [[0, 2, 2, 2]]);

	assert.equal(loops.length, 1);
	assert.deepEqual(loops[0].slice(0, 2), [2, 1]);
	assert.equal(loops[0][3], 2);
	assert.ok(channels.every(([, bone, kind]) => bone !== 2 || kind !== 1));

	assert.ok(animations.every(({ moves_bones }) => moves_bones));
	assert.deepEqual(animations.map(({ id, variation }) => [id, variation]), [[0, 0], [4, 0], [5, 1], [6, 0]]);
	assert.equal(animations[1].info.events[0].time, 0.5);
	assert.deepEqual(bones.map(({ parent, billboard, pose }) => [parent, billboard, pose]), [[-1, undefined, undefined], [0, undefined, undefined], [1, 'spherical', undefined]]);
});

test('models without animations have a pose for what is attached to them', async () => {
	const { animations, channels, bones } = await core.with_config({ modelsExportAnimations: false }, async () => {
		const writer = create_model(SceneWriter, 'still');
		writer.setBoneIndexArray(get_weights(0).boneIndices);
		writer.equipment_models[0].boneIndices = get_weights(0).boneIndices;
		writer.bones[1].rotation = get_track([[0]], [[[0, 0, 2, 0]]]);
		await writer.write();
		return read_scene('still');
	});

	assert.ok(animations === undefined && channels === undefined);

	// the first moves the body, so it stays at rest.
	assert.deepEqual(bones.map(bone => bone.pose), [undefined, { rotation: [0, 0, 1, 0] }, undefined]);
});

test('models without a skeleton, geometry or textures can be written', async () => {
	const writer = new SceneWriter(path.join(directory, 'empty'), 'empty');
	writer.addMesh('mesh', [], '');
	await writer.write();

	const { bones, images, materials, meshes, vertices } = read_scene('empty');
	assert.equal(bones, undefined);
	assert.deepEqual([images, materials], [[], []]);
	assert.deepEqual([meshes.length, vertices[0].positions], [1, []]);
});

test('Blender creates the same from this as from a GLB file', async t => {
	const [install] = await require_source('blender').find_supported_installations();
	if (install === undefined)
		return t.skip('Blender 5.0 or newer is not installed');

	const BlendExporter = require_source('3D/exporters/BlendExporter');
	const helper = { clearCurrentTask: () => {}, setCurrentTaskName: () => {} };
	const exporter = await BlendExporter.start();
	const files = [];

	try {
		for (const [name, settings] of [['moving', { modelsExportAnimations: true }], ['still', { modelsExportAnimations: false }], ['simple', { exportSimpleMaterials: true }]]) {
			for (const [Writer, format] of [[GLTFWriter, 'glb'], [SceneWriter, 'scene']]) {
				const file = path.join(directory, format, name + '.blend');
				files.push(file);
				await core.with_config(settings, () => exporter.export(file, '.' + format, helper, staged => {
					const writer = create_model(Writer, path.basename(file, '.blend'));
					writer.out = staged;
					return writer.write(true, format);
				}));
			}
		}
	} finally {
		await exporter.close();
	}

	const script = path.join(__dirname, 'compare_blend.py');
	const { stdout } = await promisify(execFile)(install.executable, ['--background', '--factory-startup', '--python-exit-code', '1', '--python', script, '--', path.dirname(files[0]), path.dirname(files[1])]);
	assert.match(stdout, /same moving.blend/, stdout);
	assert.match(stdout, /same still.blend/, stdout);

	// simple ones are made by the application in one of them, and by the extension in the other. The names of
	// these materials are not the same, but everything that they are used for is.
	const [, differences] = stdout.match(/DIFFERENT simple.blend: .*\r?\n((?: {4}.*\r?\n)*)/) ?? [];
	assert.deepEqual(differences?.trim().split(/\r?\n/).filter(line => !/^ *(material|object .*: materials$)/.test(line)), [], stdout);
	assert.match(stdout, /4 actions/, stdout);
});

test('the numbers about a model are the same as in Blender', async t => {
	const recorder = require_source('export-recorder');
	const write = async (Writer, out) => {
		// Blender turns what faces the camera, unlike any other software.
		const writer = create_model(Writer, 'numbers', 0);
		writer.out = out;
		await writer.write(true, path.extname(out).substring(1));
	};
	const get_contents = async settings => await recorder.record(async ({ contents }) => {
		const file = path.join(directory, 'numbers.gltf');
		await core.with_config(settings, () => write(GLTFWriter, file));
		return contents.get(file);
	});

	const moving = await get_contents({ modelsExportAnimations: true });
	const still = await get_contents({ modelsExportAnimations: false });

	// the first bone is twice as large when standing, and everything is 1.5 times as large.
	assert.deepEqual(still, { triangles: 4, objects: 4, materials: 3, bounds: { min: [0, 0, 0], max: [7.5, 0, 3.75] } });
	assert.deepEqual(moving, { triangles: 4, objects: 4, materials: 3, bounds: { min: [0, 0, 0], max: [15, 0, 7.5] } });

	const [install] = await require_source('blender').find_supported_installations();
	if (install === undefined)
		return t.skip('Blender 5.0 or newer is not installed');

	const BlendExporter = require_source('3D/exporters/BlendExporter');
	const helper = { clearCurrentTask: () => {}, setCurrentTaskName: () => {} };
	const exporter = await BlendExporter.start();

	try {
		for (const [name, settings] of [['moving', { exportUnits: 'metres', exportFront: '-Y' }], ['still', { modelsExportAnimations: false }]]) {
			const expected = await get_contents(settings);
			const file = path.join(directory, 'numbers', name + '.blend');
			const actual = await recorder.record(async ({ contents }) => {
				await core.with_config(settings, () => exporter.export(file, '.scene', helper, staged => write(SceneWriter, staged)));
				return contents.get(file);
			});

			assert.equal(actual.collision_triangles, 0);

			// triangles with the same vertices are only once in Blender, no matter which way they face.
			assert.equal(actual.triangles, expected.triangles - 1);
			for (const [i, value] of [...actual.bounds.min, ...actual.bounds.max].entries())
				assert.ok(Math.abs(value - [...expected.bounds.min, ...expected.bounds.max][i]) < 1e-5, JSON.stringify([actual, expected]));
		}
	} finally {
		await exporter.close();
	}
});

test('models have the units and front which were chosen', async () => {
	const write = settings => core.with_config(settings, async () => {
		await create_model(SceneWriter, 'space', 0x10).write();
		return read_scene('space');
	});

	const original = await write({});
	assert.deepEqual([original.units, original.front], ['yards', '+X']);
	assert.equal(original.bones[2].billboard, 'x');

	// these are like in glTF, where Y is up and -Z is what Blender has as +Y.
	const converted = await write({ exportUnits: 'metres', exportFront: '+Y' });
	const turn = ([x, y, z], scale = Math.fround(0.9144)) => [z, y, -x].map(value => Math.fround(value * scale) + 0);
	const is_near = (values, expected) => values.flat().forEach((value, i) => assert.ok(Math.abs(value - expected.flat()[i]) < 1e-6, values + ' instead of ' + expected));

	is_near(converted.vertices[0].positions, original.vertices[0].positions.map(position => turn(position)));
	is_near(converted.vertices[0].normals, original.vertices[0].normals.map(normal => turn(normal, 1)));
	is_near(converted.bones.map(bone => bone.pivot), original.bones.map(bone => turn(bone.pivot)));
	is_near(converted.keyframes[0].values, original.keyframes[0].values.map(value => turn(value)));
	is_near(converted.keyframes[1].values, original.keyframes[1].values.map(([x, y, z, w]) => [z, y, -x, w]));
	assert.deepEqual(converted.keyframes.map(({ times }) => times), original.keyframes.map(({ times }) => times));
	assert.equal(converted.bones[2].billboard, 'y');

	is_near([converted.attachments[0].position], [turn(original.attachments[0].position)]);
	is_near([converted.cameras[0].position], [turn(original.cameras[0].position)]);
	is_near([[converted.cameras[0].far, converted.animations[0].info.moveSpeed]], [[50, 2.5].map(value => Math.fround(value * 0.9144))]);

	// the size of a creature is not part of its units, and what emitters are set to refers to the axes of the game.
	assert.equal(converted.scale, original.scale);
	const [{ info, rotation }] = converted.emitters;
	is_near([[info.speed, ...info.gravity, ...info.sizes[0].value]], [[2, 0, 0, -4, 1, 2].map(value => value * 0.9144)]);
	is_near([rotation], [[0, Math.SQRT1_2, 0, Math.SQRT1_2]]);
	assert.equal(original.emitters[0].rotation, undefined);
});

test('files only say what their units and front are if these are not those of the game', async () => {
	const write = async settings => {
		await core.with_config(settings, () => create_model(GLTFWriter, 'space').write());
		return JSON.parse(fs.readFileSync(path.join(directory, 'space.gltf'), 'utf8')).extras.wow_export;
	};

	const original = await write({});
	assert.deepEqual(Object.keys(original), ['tracks']);
	assert.deepEqual(await write({ exportFront: '-Y' }), { units: 'yards', front: '-Y', ...original });
});

test('Blender shows the same model with all units and fronts', async t => {
	const [install] = await require_source('blender').find_supported_installations();
	if (install === undefined)
		return t.skip('Blender 5.0 or newer is not installed');

	const BlendExporter = require_source('3D/exporters/BlendExporter');
	const helper = { clearCurrentTask: () => {}, setCurrentTaskName: () => {} };
	const exporter = await BlendExporter.start();

	// each with another kind of billboard.
	const spaces = [['metres', '+Y', 0x8], ['yards', '-Y', 0x40], ['metres', '-Y', 0x10], ['yards', '+Y', 0x20], ['metres', '+X', 0x40]];
	const runs = [];

	try {
		for (const [index, [exportUnits, exportFront, billboard]] of spaces.entries()) {
			const write = async (name, settings, Writer, format) => {
				const file = path.join(directory, name + index, 'model.blend');
				await core.with_config(settings, () => exporter.export(file, '.' + format, helper, staged => {
					const writer = create_model(Writer, 'model', billboard);
					writer.out = staged;
					return writer.write(true, format);
				}));

				return file;
			};

			const settings = { exportUnits, exportFront };
			runs.push([await write('original', {}, SceneWriter, 'scene'), await write('scene', settings, SceneWriter, 'scene'), await write('glb', settings, GLTFWriter, 'glb')]);
		}
	} finally {
		await exporter.close();
	}

	const script = path.join(__dirname, 'compare_space.py');
	await Promise.all(runs.map(async (files, index) => {
		const { stdout } = await promisify(execFile)(install.executable, ['--background', '--factory-startup', '--python-exit-code', '1', '--python', script, '--', '1e-5', ...files]);
		const results = [...stdout.matchAll(/^SPACE (.+)$/gm)].map(match => JSON.parse(match[1]));

		assert.equal(results.length, 2, stdout);
		for (const { units, front, compared, missing, wrong, examples } of results) {
			assert.deepEqual([units, front], spaces[index].slice(0, 2));
			assert.ok(compared > 100);
			assert.deepEqual([missing, wrong, examples], [[], 0, []]);
		}
	}));
});
