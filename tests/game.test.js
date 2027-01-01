/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// These use an installation of the current retail version, and are skipped without one.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { ROOT, require_source, start, preload } = require('./headless');

const GAME_PATH = process.env.TEST_GAME_PATH;
const MURLOC = 'creature/murloc2/murloc2.m2';
const FARM = 'world/wmo/azeroth/buildings/human_farm/farm.wmo';
const OLD_FARM = 'world/wmo/azeroth/buildings/duskwood_human_farm/humanfarm_ab.wmo';
const ICON = 'interface/icons/inv_sword_39.blp';

// has reflections, effects around it and a surface which is only visible in some animations
const VOIDWALKER = 'creature/voidwalkeroutland/voidwalker_outland.m2';

// its rocks blend several textures
const BRIDGE = 'world/wmo/expansion09/exterior/10xt_exterior_rockbridge08.wmo';

// a mount which has several looks
const MECHANOCAT = 'mount:1239';

// Goldshire
const TILE = '31_49';

// lists the objects of .blend files, and then those which the extension adds when importing the first of them.
const LIST_OBJECTS = `
import json, sys
import bpy

directory, *files = sys.argv[sys.argv.index('--') + 1:]
sys.path.insert(0, directory)
sys.dont_write_bytecode = True
from wow_export import ui

def list_objects():
    bpy.context.view_layer.update()
    print('OBJECTS ' + json.dumps([{
        'name': obj.name, 'mesh': obj.data and obj.data.name, 'collections': [collection.name for collection in obj.users_collection],
        'is_visible': obj.visible_get(), 'is_rendered': not obj.hide_render,
        'is_at_parent': obj.parent is not None and obj.matrix_world == obj.parent.matrix_world,
        'position': list(obj.matrix_world.translation), 'source': {key: value for key, value in obj.items() if key.startswith('wow_') and key != 'wow_origin'},
    } for obj in bpy.context.scene.objects]), flush=True)

for file in files:
    bpy.ops.wm.open_mainfile(filepath=file, load_ui=False)
    list_objects()

bpy.ops.wm.read_factory_settings(use_empty=True)
ui._append_blend(bpy.context, files[0])
list_objects()
`;

// lists what the meshes and materials of .blend files consist of.
const LIST_MESHES = `
import json, sys
import bpy

for file in sys.argv[sys.argv.index('--') + 1:]:
    bpy.ops.wm.open_mainfile(filepath=file, load_ui=False)
    print('MESHES ' + json.dumps({
        'meshes': [{'name': mesh.name, 'uvs': len(mesh.uv_layers), 'colors': len(mesh.color_attributes), 'triangles': len(mesh.polygons)} for mesh in bpy.data.meshes],
        'textures': [sum(node.type == 'TEX_IMAGE' for node in material.node_tree.nodes) for material in bpy.data.materials if material.node_tree],
        'frames': [action.frame_range[1] for action in bpy.data.actions],
    }), flush=True)
`;

// compares the UV maps, colors and textures of buildings in Blender with those of the first file of each list.
const COMPARE_LAYERS = `
import json, os, sys
import bpy
import numpy as np

directory, *lists = sys.argv[sys.argv.index('--') + 1:]
sys.path.insert(0, directory)
sys.dont_write_bytecode = True
from wow_export.importer import Importer, ImportSettings

def read(layer, key, size):
    values = np.empty(len(layer) * size, dtype=np.float32)
    layer.foreach_get(key, values)
    return values

def list_textures(material):
    """Names of textures along with their UV map."""
    links = [(link.from_node, link.to_node) for link in material.node_tree.links]
    nodes = [node for node in material.node_tree.nodes if node.type == 'TEX_IMAGE']
    return sorted((os.path.splitext(os.path.basename(node.image.name))[0].lower().removeprefix('mat_').split('.')[0], *(
        source.uv_map for source, target in links if target == node and source.type == 'UVMAP')) for node in nodes)

def describe():
    mesh = max((obj.data for obj in bpy.context.scene.objects if obj.type == 'MESH'), key=lambda mesh: len(mesh.polygons))
    values = {layer.name: read(layer.uv, 'vector', 2) for layer in mesh.uv_layers}
    values.update({attribute.name: read(attribute.data, 'color', 4) for attribute in mesh.color_attributes})
    textures = [list_textures(material) for material in mesh.materials]
    slots = np.zeros(len(mesh.polygons), dtype=np.int32)
    mesh.polygons.foreach_get('material_index', slots)
    return values, [textures[slot] for slot in slots]

for entry in map(json.loads, lists):
    expected = None
    for file in entry['files']:
        if file.endswith('.blend'):
            bpy.ops.wm.open_mainfile(filepath=file, load_ui=False)
        else:
            bpy.ops.wm.read_factory_settings(use_empty=True)
            Importer(ImportSettings(simple_materials=entry['simple'])).import_file(file)

        values, textures = describe()
        expected = expected or (values, textures)
        print('LAYERS ' + json.dumps({
            'names': list(values), 'textures': max(map(len, textures)), 'is_same': textures == expected[1] and all(
                len(values[name]) == len(data) and bool(np.allclose(values[name], data, atol=1e-3)) for name, data in expected[0].items()),
        }), flush=True)
`;

// describes how the terrain of .obj files looks in Blender, to compare it.
const LIST_TERRAIN = `
import hashlib, json, sys
import bpy
import numpy as np

directory, *paths = sys.argv[sys.argv.index('--') + 1:]
sys.path.insert(0, directory)

from wow_export.importer import Importer, ImportSettings


def read(collection, attribute, size, kind=np.float32):
    values = np.empty(len(collection) * size, dtype=kind)
    collection.foreach_get(attribute, values)
    return values


def describe(image):
    pixels = np.empty(len(image.pixels), dtype=np.float32)
    image.pixels.foreach_get(pixels)
    return hashlib.md5(np.rint(pixels * 255).astype(np.uint8).tobytes()).hexdigest(), image.colorspace_settings.is_data, image.alpha_mode, tuple(image.size)


for path in paths:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    importer = Importer(ImportSettings())
    importer.import_file(path)

    images = {image.name: describe(image) for image in bpy.data.images}
    mesh = max(bpy.data.meshes, key=lambda mesh: len(mesh.vertices))
    looks = []
    for material in mesh.materials:
        # everything that nodes are set to, and what is connected to them.
        nodes = [[node.name, node.type == 'TEX_IMAGE' and node.image and images[node.image.name], [
            (socket.identifier, [link.from_node.name for link in socket.links] or np.ravel(getattr(socket, 'default_value', 0)).tolist())
            for socket in node.inputs]] for node in material.node_tree.nodes]
        looks.append([material.name, hashlib.md5(repr(nodes).encode()).hexdigest()])

    print('TERRAIN ' + json.dumps({
        # there is no difference between 0 and -0.
        'uvs': hashlib.md5((read(mesh.uv_layers[0].data, 'uv', 2) + 0).tobytes()).hexdigest(),
        'faces': hashlib.md5(read(mesh.polygons, 'material_index', 1, np.int32).tobytes()).hexdigest(),
        'looks': looks,
        'images': sorted(images.values()),
        'edges': sorted({node.extension for material in mesh.materials for node in material.node_tree.nodes if node.type == 'TEX_IMAGE'}),
        'warnings': importer.warnings,
    }), flush=True)
`;

// lists where the objects of maps are, along with their size.
const LIST_IMPORTED = `
import json, sys
import bpy
import numpy as np

directory, glb, blend = sys.argv[sys.argv.index('--') + 1:]
sys.path.insert(0, directory)

from wow_export.importer import Importer, ImportSettings


def list_placed():
    bpy.context.view_layer.update()
    placed = []
    for obj in bpy.data.objects:
        name = obj.get('wow_placement_id') or (obj.get('wow_game_object_id') and f"game object {obj['wow_game_object_id']}")
        if name and obj.type == 'MESH' and obj.data.vertices:
            corners = np.array([obj.matrix_world @ vertex.co for vertex in obj.data.vertices])
            placed.append((name, {'triangles': len(obj.data.loop_triangles) or sum(len(face.vertices) - 2 for face in obj.data.polygons), 'corners': [*corners.min(0).tolist(), *corners.max(0).tolist()]}))

    print('PLACED ' + json.dumps(placed), flush=True)


bpy.ops.wm.read_factory_settings(use_empty=True)
Importer(ImportSettings()).import_file(glb)
list_placed()
bpy.ops.wm.open_mainfile(filepath=blend, load_ui=False)
list_placed()
`;

describe('with a game', { skip: GAME_PATH ? false : 'TEST_GAME_PATH is not set' }, () => {
	let core;
	let call;
	let directory;

	// files of an export which are missing or empty.
	const get_missing_files = report => report.results.flatMap(result => result.files.items).filter(file => {
		return !(fs.statSync(path.join(report.directory, file), { throwIfNoEntry: false })?.size > 0);
	});

	// contents of a .glb file, without its binary data.
	const read_glb = file => {
		const data = fs.readFileSync(file);
		assert.equal(data.toString('latin1', 0, 4), 'glTF');
		assert.equal(data.readUInt32LE(8), data.length);
		return JSON.parse(data.toString('utf8', 20, 20 + data.readUInt32LE(12)));
	};

	before(async () => {
		directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wow_export_test_'));
		core = start(directory);
		await preload();

		({ call } = require_source('api'));
		const game = await call('open_game', { path: GAME_PATH, product: 'wow' });
		assert.equal(game.product, 'wow');
	});

	after(() => {
		assert.equal(core.view.isBusy, 0);
		assert.equal(core.view.isLoading, false);
		assert.equal(core.view.config.exportDirectory, directory);
		require_source('mmap').release_virtual_files();
		fs.rmSync(directory, { recursive: true, force: true });
	});

	test('a game stays open until the application is restarted', async () => {
		const { builds } = await call('list_builds', { path: GAME_PATH });
		assert.ok(builds.some(build => build.product === 'wow'));

		assert.deepEqual(await call('open_game', { path: GAME_PATH, product: 'wow' }), (await call('get_status')).game);
		await assert.rejects(call('open_game', { path: GAME_PATH, product: 'nothing' }), { code: 'NOT_FOUND' });
	});

	test('models can be found and described', async () => {
		const { total, models } = await call('search_models', { query: 'murloc2', type: 'M2', limit: 1 });
		assert.ok(total >= 1);
		assert.equal(models[0].file, MURLOC);

		const model = await call('describe_model', { model: models[0].file_data_id });
		assert.equal(model.file, MURLOC);
		assert.ok(model.skins.total > 1 && model.animations.items.some(animation => animation.name === 'Stand'));

		const farm = await call('describe_model', { model: FARM });
		assert.deepEqual(farm.groups.items.map(group => group.name), ['exterior', 'interior']);
		assert.ok(farm.doodad_sets.items.some(set => set.name === 'Set_A' && set.doodads > 0));

		await assert.rejects(call('describe_model', { model: 'creature/murloc2/murlok2.m2' }), error => error.code === 'NOT_FOUND' && error.details.suggestions.includes(MURLOC));
		await assert.rejects(call('describe_model', { model: FARM.replace('.wmo', '_000.wmo') }), { code: 'INVALID' });
		await assert.rejects(call('describe_model', { model: 'creature/murloc2/murloc2_green.blp' }), { code: 'INVALID' });
	});

	test('exports are the same in a folder which the user has allowed', async t => {
		const other = fs.mkdtempSync(path.join(os.tmpdir(), 'wow_export_other_'));
		core.view.config.assistantExportFolders = [other];

		t.after(() => {
			core.view.config.assistantExportFolders = [];
			fs.rmSync(other, { recursive: true, force: true });
		});

		const params = { models: [{ model: MURLOC }], format: 'OBJ' };
		const [expected, actual] = [await call('export_models', { ...params, folder: 'here' }), await call('export_models', { ...params, folder: path.join(other, 'there') })];
		assert.equal(actual.directory, path.join(other, 'there'));
		assert.ok(actual.results[0].output.startsWith(actual.directory));
		assert.deepEqual(actual.results[0].files, expected.results[0].files);
		assert.ok(actual.results[0].files.total > 2);

		for (const file of actual.results[0].files.items)
			assert.ok(fs.readFileSync(path.join(actual.directory, file)).equals(fs.readFileSync(path.join(expected.directory, file))), file);

		core.view.config.assistantExportFolders = [];
		await assert.rejects(call('export_models', { ...params, folder: path.join(other, 'there') }), { code: 'INVALID' });
	});

	test('models are exported in all formats, with everything they need', async () => {
		const triangles = [];
		for (const format of ['GLB', 'GLTF', 'OBJ', 'STL', 'RAW']) {
			const report = await call('export_models', { models: [{ model: MURLOC }, { model: FARM, doodad_sets: ['Set_A'] }], format, folder: format, options: { related_files: true, collision: true } });
			assert.equal(report.exported, 2, format);
			assert.deepEqual(get_missing_files(report), []);

			for (const { output, files, file_size } of report.results) {
				assert.ok(files.items.includes(path.relative(report.directory, output).replaceAll('\\', '/')));
				assert.equal(file_size, fs.statSync(output).size);
				assert.ok(files.total > files.items.length || files.size === files.items.reduce((sum, file) => sum + fs.statSync(path.join(report.directory, file)).size, 0));
			}

			const [murloc, farm] = report.results.map(({ contents }) => contents);
			if (format === 'RAW') {
				assert.deepEqual([murloc, farm], [undefined, undefined]);
			} else {
				triangles.push([murloc.triangles, farm.triangles]);
				assert.equal(farm.placed_objects > 0, format === 'OBJ');
				assert.ok(farm.collision_triangles > 100);
				assert.ok(murloc.bounds.max[2] > 1 && murloc.bounds.max[2] < 2 && Math.abs(murloc.bounds.min[2]) < 0.1);
			}

			if (format === 'STL')
				assert.deepEqual(report.results.map(({ output }) => fs.readFileSync(output).readUInt32LE(80)), triangles[0]);

			const names = report.results[0].files.items.map(file => path.extname(file));
			if (format === 'OBJ')
				assert.ok(names.includes('.mtl') && names.includes('.png'));
			else if (format === 'GLTF')
				assert.ok(names.includes('.bin') && names.includes('.png'));
			else if (format === 'RAW')
				assert.ok(names.includes('.skin') && names.includes('.blp'));
		}

		// all formats have the same.
		assert.deepEqual(triangles, Array(4).fill(triangles[0]));
	});

	test('glTF files have what Blender needs to light buildings and turn billboards', async () => {
		const report = await call('export_models', { models: [{ model: FARM }, { model: 'creature/voidwalkeroutland/voidwalker_outland.m2' }], format: 'GLB', folder: 'extras' });
		const [farm, voidwalker] = report.results.map(({ output }) => read_glb(output));

		const { POSITION, _WOW_LIGHT } = farm.meshes[0].primitives[0].attributes;
		const light = farm.accessors[_WOW_LIGHT];
		assert.equal(light.type, 'VEC3');
		assert.equal(light.count, farm.accessors[POSITION].count);
		assert.ok(light.min.every(value => value >= 0) && light.max.every(value => value > 0 && value <= 2));

		const billboards = voidwalker.nodes.filter(node => node.extras?.wow_export?.billboard);
		assert.ok(billboards.length > 0 && billboards.every(node => node.extras.wow_export.billboard === 'spherical'));
		assert.ok(billboards.every(node => voidwalker.skins[0].joints.includes(voidwalker.nodes.indexOf(node))));
	});

	test('models have the skin which was chosen', async () => {
		const { skins } = await call('describe_model', { model: MURLOC });
		const [first, second] = skins.items;

		const report = await call('export_models', { models: [{ model: MURLOC }, { model: MURLOC, skin: second.name }], format: 'OBJ', folder: 'skins' });
		assert.deepEqual(report.results.map(result => result.skin), [first.name, second.name]);
		assert.deepEqual(report.results.map(result => path.basename(result.output)), ['murloc2.obj', second.name + '.obj']);

		for (const [index, skin] of [first, second].entries())
			assert.ok(report.results[index].files.items.includes(skin.textures[0].replace('.blp', '.png')));

		const by_display = await call('export_models', { models: [{ model: MURLOC, skin: second.display_id }], format: 'GLB', folder: 'skins' });
		assert.equal(by_display.results[0].skin, second.name);
		assert.ok(read_glb(by_display.results[0].output).images.length > 0);
	});

	test('options only apply to one call', async () => {
		const models = [{ model: MURLOC }];
		const animated = await call('export_models', { models, format: 'GLB', folder: 'options', options: { animations: true } });
		assert.ok(read_glb(animated.results[0].output).animations.length > 0);
		assert.equal(animated.options.animations, true);

		const existing = await call('export_models', { models, format: 'GLB', folder: 'options', overwrite: false });
		assert.equal(existing.results[0].already_existed, true);
		assert.ok(read_glb(existing.results[0].output).animations.length > 0);

		const plain = await call('export_models', { models, format: 'GLB', folder: 'options', options: { textures: false } });
		assert.equal(read_glb(plain.results[0].output).animations, undefined);
		assert.equal(read_glb(plain.results[0].output).images, undefined);
		assert.equal(core.view.config.modelsExportTextures, true);
	});

	test('models have only the animations which were chosen', async () => {
		const run = (models, animations) => call('export_models', { models: models.map(model => ({ model })), format: 'GLB', folder: 'chosen', overwrite: true, options: { animations, textures: false } });
		const get_id = animation => Number(animation.name.match(/ID (\d+)/)?.[1] ?? animation.extras.wow_export.id);

		const report = await run([MURLOC, FARM], ['run', { name: 'Stand', as: 'idle' }, 'Stand_1', 'Jumping']);
		assert.equal(report.exported, 2);
		assert.match(report.results[0].warnings.join(), /no animation Jumping, but it has .*Jump/);
		assert.match(report.results[1].warnings.join(), /WMO have no animations/);
		assert.deepEqual(report.options.animations, ['run', { name: 'Stand', as: 'idle' }, 'Stand_1', 'Jumping']);

		const chosen = read_glb(report.results[0].output).animations;
		assert.deepEqual(chosen.map(animation => animation.name), ['Run (ID 5 variation 0)', 'idle', 'Stand (ID 0 variation 1)']);

		const all = read_glb((await run([MURLOC], true)).results[0].output).animations;
		const others = [5, 0].map(id => all.find(animation => get_id(animation) === id));
		assert.deepEqual(chosen.slice(0, 2).map(animation => animation.channels), others.map(animation => animation.channels));
		assert.equal(core.config.modelsExportAnimationList, undefined);

		await assert.rejects(run([MURLOC], ['Run', 'run']), { code: 'INVALID' });
		await assert.rejects(run([MURLOC], [{ name: 'Run', as: 'a' }, { name: 'Walk', as: 'A' }]), { code: 'INVALID' });
	});

	test('models with the skeleton of another have all of their animations', async () => {
		const NIGHTBORNE = 'character/nightborne/female/nightbornefemale.m2', SYLVANAS = 'creature/sylvanasshadowlands/sylvanasshadowlands.m2';
		const run = (model, animations) => call('export_models', { models: [{ model }], format: 'GLB', folder: 'own_animations', overwrite: true, options: { animations, textures: false } });

		// the others are from night elves, and one of these is in a file of its own.
		for (const [model, names] of [[NIGHTBORNE, ['Stand', 'BarServerStand', 'CustomSpell06']], [SYLVANAS, ['Stand', 'Custom0', 'CustomSpell05']]]) {
			const { items } = (await call('describe_model', { model, limit: 500 })).animations;
			const [result] = (await run(model, names)).results;
			assert.equal(result.warnings, undefined);

			const { animations, accessors } = read_glb(result.output);
			assert.equal(animations.length, names.length);

			for (const [index, name] of names.entries()) {
				const { milliseconds } = items.find(animation => animation.name === name);
				assert.equal(animations[index].extras.wow_export.duration, milliseconds / 1000);

				const lengths = animations[index].samplers.map(({ input }) => accessors[input]).filter(({ count }) => count > 1);
				assert.ok(lengths.length > 50, model + ' ' + name + ' ' + lengths.length);
				assert.ok(Math.abs(Math.max(...lengths.map(({ max }) => max[0])) - milliseconds / 1000) < 0.05);
			}
		}
	});

	test('models are described with what a game needs', async () => {
		const get_details = (model, params) => call('describe_model', { model, details: true, ...params });
		const { animations, bones, attachments } = await get_details('character/human/female/humanfemale_hd.m2', { limit: 60 });

		const run = animations.items.find(({ name }) => name === 'Run');
		assert.deepEqual([run.id, run.speed, run.blend_in], [5, 7, 150]);
		assert.equal(run.events['Footstep $FSD'].length, 2);
		assert.ok(run.events['Footstep $FSD'].every(time => time > 0 && time < run.milliseconds));
		assert.ok(animations.items.some(({ name }) => name === 'Stand_1'));

		assert.ok(bones.named.total > 10 && bones.named.total < bones.total);
		assert.ok(bones.named.items.includes('bone_Head'));

		// Z is up, and the right hand is on the right of who looks along X.
		const get_position = name => attachments.items.find(attachment => attachment.name === name).position;
		const [head, right, left] = ['attach_Helm', 'attach_HandRight', 'attach_HandLeft'].map(get_position);
		assert.ok(head[2] > 1.5 && right[2] < head[2] && right[1] < 0 && left[1] > 0);
		assert.ok(attachments.items.every(({ bone }) => bone.startsWith('bone_')));

		// the next page continues with the same names, which can be used for exports.
		const [first, second] = [await get_details(MURLOC, { limit: 3 }), await get_details(MURLOC, { limit: 3, offset: 3 })];
		assert.deepEqual([...first.animations.items, ...second.animations.items].map(({ name }) => name), ['Stand', 'Stand_1', 'Stand_2', 'Stand_3', 'Death', 'Death_1']);

		await assert.rejects(get_details(FARM), { code: 'INVALID' });
	});

	test('simple materials have a single texture and UV map', async t => {
		const models = [VOIDWALKER, FARM, BRIDGE].map(model => ({ model }));
		const run = (format, simple_materials) => call('export_models', { models, format, folder: simple_materials ? 'simple' : 'normal', options: { simple_materials, animations: false, collision: false } });
		const count_triangles = ({ meshes, accessors }) => meshes.flatMap(mesh => mesh.primitives).reduce((count, { indices }) => count + accessors[indices].count / 3, 0);

		const [simple, normal] = [await run('GLB', true), await run('GLB', false)];
		assert.deepEqual(normal.results.map(result => result.left_out), [undefined, undefined, undefined]);

		for (const [index, { output, left_out }] of simple.results.entries()) {
			const root = read_glb(output);
			const attributes = new Set(root.meshes.flatMap(mesh => mesh.primitives).flatMap(primitive => Object.keys(primitive.attributes)));
			assert.deepEqual([...attributes].filter(name => !['POSITION', 'NORMAL', 'JOINTS_0', 'WEIGHTS_0'].includes(name)), ['TEXCOORD_0']);
			assert.ok(root.materials.length > 0 && root.images.length <= root.materials.length);

			const { effect_triangles = 0, hidden_triangles = 0 } = left_out;
			assert.equal(count_triangles(root) + effect_triangles + hidden_triangles, count_triangles(read_glb(normal.results[index].output)));
		}

		const [voidwalker, farm, bridge] = simple.results.map(result => result.left_out);
		assert.ok(voidwalker.effect_triangles > 0 && voidwalker.hidden_triangles > 0 && voidwalker.material_layers > 0);
		assert.equal(farm.vertex_colors, 1);
		assert.equal(bridge.material_layers, 1);

		// the rocks were a single surface.
		assert.ok(read_glb(simple.results[2].output).meshes.length > read_glb(normal.results[2].output).meshes.length);

		const [install] = await require_source('blender').find_supported_installations();
		if (install === undefined)
			return t.skip('Blender 5.0 or newer is not installed');

		const blend = await run('BLEND', true);
		const get_counts = ({ left_out }) => [left_out.effect_triangles, left_out.hidden_triangles, left_out.uv_maps, left_out.material_layers];
		assert.deepEqual(blend.results.map(get_counts), simple.results.map(get_counts));

		// the water of this tile has no UV map in the game.
		const tile = await call('export_map_tiles', { map: 'azeroth', tiles: [TILE], format: 'BLEND', terrain_textures: 'LOD', folder: 'simple', options: { simple_materials: true, doodads: false, foliage: false, building_doodads: false, collision: false, liquids: true } });
		assert.equal(tile.exported, 1);

		const script = path.join(directory, 'list_meshes.py');
		fs.writeFileSync(script, LIST_MESHES);
		const files = [...blend.results, ...tile.results].map(({ output }) => output);
		const { stdout } = await promisify(execFile)(install.executable, ['--background', '--factory-startup', '--python-exit-code', '1', '--python', script, '--', ...files], { maxBuffer: 1 << 28 });
		const contents = [...stdout.matchAll(/^MESHES (.*)$/gm)].map(match => JSON.parse(match[1]));

		assert.equal(contents.length, 4);
		for (const { meshes, textures } of contents) {
			assert.deepEqual(meshes.filter(({ uvs, colors }) => uvs !== 1 || colors > 0), []);
			assert.ok(meshes.length > 0 && textures.every(count => count <= 1));
		}

		assert.ok(contents[3].meshes.some(({ name }) => name.includes('Liquid')));
		for (const [index, { output }] of simple.results.entries())
			assert.equal(contents[index].meshes.reduce((count, { triangles }) => count + triangles, 0), count_triangles(read_glb(output)));
	});

	test('buildings painted with several materials look the same in Blender, no matter which format they have', async t => {
		const run = async (format, simple_materials = false) => {
			const { results } = await call('export_models', { models: [{ model: BRIDGE }], format, folder: 'layers_' + simple_materials, options: { simple_materials, collision: false, ...(format === 'OBJ' && { metadata: true }) } });
			return results[0].output;
		};

		const [glb, gltf, obj] = [await run('GLB'), await run('GLTF'), await run('OBJ')];
		const { meshes, accessors, images } = read_glb(glb);
		const { POSITION, _WOW_BLEND } = meshes[0].primitives[0].attributes;
		assert.equal(accessors[_WOW_BLEND].type, 'VEC4');
		assert.equal(accessors[_WOW_BLEND].count, accessors[POSITION].count);

		const layered = meshes.map(mesh => mesh.extras.wow_export_wmo).filter(state => state.layers);
		assert.ok(layered.length > 0 && layered.every(({ layers, heights }) => [layers, heights].every(list => list.length === 4 && list.every(image => image < images.length))));

		// .obj files keep a single UV layer, as other software does not know of more.
		assert.doesNotMatch(fs.readFileSync(obj, 'utf8'), /^vt[2-4]/m);
		const { vertexData } = JSON.parse(fs.readFileSync(obj.replace('.obj', '.json')));
		for (const layer of ['uv', 'uv3', 'uv4'])
			assert.equal(Buffer.from(vertexData[layer], 'base64').length, vertexData.vertices * 8);

		const [install] = await require_source('blender').find_supported_installations();
		if (install === undefined)
			return t.skip('Blender 5.0 or newer is not installed');

		const lists = [];
		for (const simple of [false, true])
			lists.push(JSON.stringify({ simple, files: [await run('BLEND', simple), glb, gltf, obj] }));

		const script = path.join(directory, 'compare_layers.py');
		fs.writeFileSync(script, COMPARE_LAYERS);
		const { stdout } = await promisify(execFile)(install.executable, ['--background', '--factory-startup', '--python-exit-code', '1', '--python', script, '--', path.join(ROOT, 'addons', 'blender'), ...lists], { maxBuffer: 1 << 28 });
		const contents = [...stdout.matchAll(/^LAYERS (.*)$/gm)].map(match => JSON.parse(match[1]));

		assert.equal(contents.length, 8);
		for (const [i, { names, textures, is_same }] of contents.entries()) {
			assert.deepEqual(names, i < 4 ? ['UVMap', 'UV2Map', 'UV3Map', 'UV4Map', 'wmo_colors2'] : ['UVMap']);
			assert.ok(i < 4 ? textures > 1 : textures === 1);
			assert.ok(is_same, 'file ' + i);
		}
	});

	test('glTF files only have the textures next to them which they use', async () => {
		const models = [VOIDWALKER, BRIDGE, 'creature/ragnaros2/ragnaros2.m2'].map(model => ({ model }));
		const run = async simple_materials => {
			const { results } = await call('export_models', { models, format: 'GLTF', folder: 'gltf_' + simple_materials, overwrite: true, options: { simple_materials, particles: true, animations: false, collision: false } });
			return results.map(({ output, files }) => {
				const { images } = JSON.parse(fs.readFileSync(output, 'utf8'));
				const used = images.map(({ uri }) => path.resolve(path.dirname(output), uri));
				assert.deepEqual(used.filter(file => !fs.existsSync(file)), []);
				return { used: new Set(used).size, written: files.items.filter(file => file.endsWith('.png')).length };
			});
		};

		const [simple, normal] = [await run(true), await run(false)];
		for (const { used, written } of [...simple, ...normal])
			assert.equal(written, used);

		assert.ok(simple.every(({ written }, i) => written > 0 && written < normal[i].written));
	});

	test('exports with simple materials name those which are still see-through', async () => {
		const run = (format, simple_materials) => call('export_models', { models: [{ model: 'creature/ridinghorse/ridinghorse.m2' }, { model: 'creature/xavius/xavius_fog.m2' }], format, folder: 'see_through', overwrite: true, options: { simple_materials, animations: false } });
		const get_list = ({ results }) => results.map(({ see_through }) => see_through);
		const expected = [{ cut_out: { total: 1, items: ['ridinghorseskinblack'] } }, { blended: { total: 1, items: ['xaviusfx01'] } }];

		assert.deepEqual(get_list(await run('GLB', true)), expected);
		assert.deepEqual(get_list(await run('GLB', false)), [undefined, undefined]);

		const installs = await require_source('blender').find_supported_installations();
		if (installs.length > 0)
			assert.deepEqual(get_list(await run('BLEND', true)), expected);
	});

	test('furniture which is in several sets of a building is only exported once', async () => {
		const run = doodad_sets => call('export_models', { models: [{ model: 'world/wmo/kalimdor/buildings/goblinhut/kl_tanaris_goblinbld_b.wmo', doodad_sets }], format: 'OBJ', folder: 'furniture_' + doodad_sets.join('_') });
		const reports = [await run([0]), await run([1]), await run([0, 1])];
		assert.deepEqual(reports.map(({ results }) => results[0].contents.placed_objects), [72, 72, 72]);
	});

	test('models which fail do not stop the others', async () => {
		const report = await call('export_models', {
			models: [{ model: 'nothing.m2' }, { model: MURLOC, skin: 'nothing' }, { model: MURLOC, geosets: [12345] }, { model: FARM, skin: 1 }, { model: MURLOC, groups: [0] }, { model: MURLOC }, { model: MURLOC }],
			format: 'STL',
			folder: 'failures'
		});

		assert.deepEqual(report.results.map(result => result.error?.code), ['NOT_FOUND', 'NOT_FOUND', 'INVALID', 'INVALID', 'INVALID', undefined, 'INVALID']);
		assert.equal(report.exported, 1);
		assert.equal(report.failed, 6);
	});

	test('models without known textures have a warning', async () => {
		const report = await call('export_models', { models: [{ model: 'creature/murloc/murloc.m2' }], format: 'GLB', folder: 'warnings' });
		assert.equal(report.exported, 1);
		assert.match(report.results[0].warnings[0], /none are known/);
	});

	test('exports can be cancelled', async () => {
		const controller = new AbortController();
		const models = [{ model: MURLOC }, { model: FARM }, { model: 'creature/murloc/murloc.m2' }];
		const on_progress = ({ current }) => current === 2 && controller.abort();

		const report = await call('export_models', { models, format: 'GLB', folder: 'cancelled' }, { on_progress, signal: controller.signal });
		assert.equal(report.is_cancelled, true);
		assert.deepEqual(report.results.map(result => result.model), [MURLOC]);

		const next = await call('export_models', { models, format: 'GLB', folder: 'cancelled' });
		assert.equal(next.is_cancelled, false);
		assert.equal(next.exported, 3);
	});

	test('models are exported to .blend files', async t => {
		const installs = await require_source('blender').find_supported_installations();
		if (installs.length === 0)
			return t.skip('Blender 5.0 or newer is not installed');

		const report = await call('export_models', { models: [{ model: MURLOC, all_skins: true }], format: 'BLEND', folder: 'blend' });
		assert.equal(report.exported, 1);
		assert.ok(report.results[0].skins > 1);
		assert.deepEqual(get_missing_files(report), []);
	});

	test('animations of .blend files end on a whole frame', async t => {
		const [install] = await require_source('blender').find_supported_installations();
		if (install === undefined)
			return t.skip('Blender 5.0 or newer is not installed');

		// it has some which are just short of one, such as 79.98.
		const [glb, blend] = await Promise.all(['GLB', 'BLEND'].map(format => call('export_models', { models: [{ model: VOIDWALKER }], format, folder: 'frames', options: { animations: true } })));
		const lengths = read_glb(glb.results[0].output).animations.map(animation => animation.extras.wow_export.duration * 30);
		assert.ok(lengths.some(length => Math.floor(length) < Math.round(length)));

		const script = path.join(directory, 'list_frames.py');
		fs.writeFileSync(script, LIST_MESHES);
		const { stdout } = await promisify(execFile)(install.executable, ['--background', '--factory-startup', '--python-exit-code', '1', '--python', script, '--', blend.results[0].output], { maxBuffer: 1 << 28 });
		const { frames } = JSON.parse(stdout.match(/^MESHES (.*)$/m)[1]);
		assert.deepEqual(frames.toSorted((a, b) => a - b), lengths.map(Math.round).sort((a, b) => a - b));
	});

	test('the numbers of .blend files are those of .glb files', async t => {
		const installs = await require_source('blender').find_supported_installations();
		if (installs.length === 0)
			return t.skip('Blender 5.0 or newer is not installed');

		// a mount with its size in the game, and a building without furniture. Cameras would turn what faces them.
		const options = { animations: true, cameras: false, collision: true };
		for (const [operation, params] of [['export_creatures', { creatures: [{ creature: MECHANOCAT }] }], ['export_models', { models: [{ model: BRIDGE }], units: 'metres', front: '-Y' }]]) {
			const [glb, blend] = await Promise.all(['GLB', 'BLEND'].map(format => call(operation, { ...params, format, folder: 'numbers', options })));
			const [expected, actual] = [glb, blend].map(({ results }) => results[0].contents);

			assert.equal(actual.triangles, expected.triangles);
			assert.equal(actual.collision_triangles, expected.collision_triangles);
			assert.equal(blend.results[0].file_size, fs.statSync(blend.results[0].output).size);
			for (const corner of ['min', 'max'])
				actual.bounds[corner].forEach((value, axis) => assert.ok(Math.abs(value - expected.bounds[corner][axis]) < 2e-3, JSON.stringify([actual, expected])));
		}
	});

	test('buildings are sent to Blender without metadata which it does not use', async t => {
		const installs = await require_source('blender').find_supported_installations();
		if (installs.length === 0)
			return t.skip('Blender 5.0 or newer is not installed');

		const BlendExporter = require_source('3D/exporters/BlendExporter');
		const { _send } = BlendExporter.prototype;
		const sent = new Map();
		t.mock.method(BlendExporter.prototype, '_send', function (message, data) {
			if (data)
				sent.set(path.basename(message.file), data);

			return _send.call(this, message, data);
		});

		const blend = await call('export_models', { models: [{ model: FARM }], format: 'BLEND', folder: 'metadata' });
		assert.deepEqual(get_missing_files(blend), []);
		assert.equal(blend.results[0].warnings, undefined);

		const obj = await call('export_models', { models: [{ model: FARM }], format: 'OBJ', folder: 'metadata', options: { metadata: true } });
		const staged = JSON.parse(sent.get('farm.json'));
		const complete = JSON.parse(fs.readFileSync(obj.results[0].output.replace('.obj', '.json')));

		assert.ok(complete.doodads.length > 0 && complete.groups.every(group => group.materialInfo.length > 0 && group.vertexColours.length > 0));

		// everything else is still there.
		assert.deepEqual(Object.keys(staged), Object.keys(complete).filter(key => key !== 'doodads'));
		const groups = complete.groups.map(({ materialInfo, vertexColours, colors2, ...group }) => group);
		assert.deepEqual(staged.groups, groups);
		assert.deepEqual(staged.materials, complete.materials);
	});

	test('textures can be found and described', async () => {
		const { total, textures } = await call('search_textures', { query: 'inv_sword_39' });
		assert.ok(total >= 1);
		assert.equal(textures[0].file, ICON);

		const icon = await call('describe_texture', { texture: textures[0].file_data_id });
		assert.deepEqual([icon.file, icon.width, icon.height], [ICON, 64, 64]);
		assert.match(icon.compression, /^DXT/);
		assert.deepEqual(await call('describe_texture', { texture: ICON }), icon);

		await assert.rejects(call('describe_texture', { texture: 'interface/icons/inv_swrd_39.blp' }), error => error.code === 'NOT_FOUND' && error.details.suggestions.includes(ICON));
		await assert.rejects(call('describe_texture', { texture: MURLOC }), { code: 'INVALID' });
		await assert.rejects(call('describe_model', { model: ICON }), /export_textures/);
	});

	test('textures are exported in all formats', async () => {
		const BLPFile = require_source('casc/blp');
		const { file_data_id } = await call('describe_texture', { texture: ICON });
		const file = await core.view.casc.getFile(file_data_id);
		const data = file.readBuffer(file.byteLength, false);
		const get_png = mask => new BLPFile(new (require_source('buffer'))(data)).toPNG(mask).raw;
		const export_icon = async params => {
			const report = await call('export_textures', { textures: [ICON], ...params });
			assert.deepEqual(get_missing_files(report), []);
			return { report, contents: fs.readFileSync(report.results[0].output) };
		};

		const png = await export_icon({ format: 'PNG', folder: 'icons' });
		assert.deepEqual(png.contents, get_png(0b1111));
		assert.deepEqual(png.report.channels, ['R', 'G', 'B', 'A']);
		assert.deepEqual(png.report.results[0].files.items, [ICON.replace('.blp', '.png')]);

		const opaque = await export_icon({ format: 'PNG', folder: 'icons', channels: ['b', 'G', 'R'] });
		assert.deepEqual(opaque.contents, get_png(0b0111));
		assert.deepEqual(opaque.report.channels, ['R', 'G', 'B']);

		const webp = await export_icon({ format: 'WEBP', folder: 'icons', quality: 100 });
		assert.equal(webp.contents.toString('latin1', 8, 12), 'WEBP');
		assert.equal(webp.report.quality, 100);
		assert.ok(webp.contents.length > (await export_icon({ format: 'WEBP', folder: 'icons', quality: 10 })).contents.length);

		assert.deepEqual((await export_icon({ format: 'BLP', folder: 'icons' })).contents, data);
		assert.equal(core.view.config.exportChannelMask, 0b1111);

		await assert.rejects(export_icon({ format: 'BLP', channels: ['R'] }), { code: 'INVALID' });
		await assert.rejects(export_icon({ format: 'PNG', quality: 50 }), { code: 'INVALID' });
	});

	test('textures which fail do not stop the others', async () => {
		const params = { textures: ['nothing.blp', MURLOC, ICON, ICON], format: 'PNG', folder: 'texture_failures' };
		const report = await call('export_textures', params);
		assert.deepEqual(report.results.map(result => result.error?.code), ['NOT_FOUND', 'INVALID', undefined]);

		fs.writeFileSync(report.results[2].output, 'kept');
		const existing = await call('export_textures', { ...params, textures: [ICON], overwrite: false });
		assert.equal(existing.results[0].already_existed, true);
		assert.equal(fs.readFileSync(existing.results[0].output, 'utf8'), 'kept');
	});

	test('sounds are found by their name and described', async () => {
		const { total, sounds } = await call('search_sounds', { query: 'dayforest', limit: 2 });
		assert.ok(total > 2);
		assert.equal(sounds.length, 2);

		// strikes only have a part of this word, and flaps of a giant have no spaces between theirs.
		const search = async (query, params) => await call('search_sounds', { query, limit: 1000, ...params });
		const trikes = await search('trike');
		assert.ok(trikes.sounds[0].file.includes('goblintrike') && trikes.sounds.at(-1).file.includes('strike'));
		assert.equal((await search('giant wing flap')).sounds[0].file, 'sound/creature/wingflaps/giantwingflap1.ogg');

		const [chopper, without_speech] = [await search('chopper'), await search('chopper', { speech: false })];
		const is_speech = ({ file }) => file.includes('vo_');
		assert.ok(!is_speech(chopper.sounds[0]) && is_speech(chopper.sounds.at(-1)));
		assert.deepEqual(without_speech.sounds, chopper.sounds.filter(sound => !is_speech(sound)));

		const mount = await search('goblintrikemount');
		assert.deepEqual([mount.total, mount.similar.query], [0, 'goblintrike']);
		assert.ok(mount.similar.items.some(({ file }) => file.endsWith('veh_goblintrike_drive_loop_01.ogg')));
		assert.equal((await search('qqqqqqqqqqqq')).similar, undefined);

		const { sounds: [file, id, kit, model, nothing] } = await call('describe_sounds', { sounds: [sounds[0].file, sounds[1].file_data_id, 'kit:2523', MURLOC, 'kit:999999999'] });
		assert.deepEqual([file.file_data_id, file.format, file.channels], [sounds[0].file_data_id, 'MP3', 2]);
		assert.ok(file.seconds > 10 && file.file_size > 100000);
		assert.equal(id.file, sounds[1].file);
		assert.ok(kit.files.length > 1 && kit.files.every(({ seconds, error }) => seconds > 10 && error === undefined));
		assert.equal(model.error.code, 'INVALID');
		assert.equal(nothing.error.code, 'NOT_FOUND');
	});

	test('sounds have how loud they are inside of the application', async () => {
		const describe = async (...sounds) => (await call('describe_sounds', { sounds })).sounds;
		const decoded = [];
		const flap_samples = 16608;

		// only a browser can decode them. It returns more samples than files have, which do not count.
		globalThis.OfflineAudioContext = class {
			constructor(channels, length, sample_rate) {
				Object.assign(this, { channels, sample_rate });
			}

			async decodeAudioData(data) {
				decoded.push([this.channels, this.sample_rate, data.byteLength]);
				const samples = new Float32Array(this.sample_rate);
				if (this.channels === 1)
					samples.fill(0.5, 1000, 16000).fill(0.5, flap_samples);

				return { numberOfChannels: this.channels, getChannelData: () => samples };
			}
		};

		try {
			const [music, flap] = await describe('sound/music/zonemusic/forest/dayforest01.mp3', 'sound/creature/wingflaps/giantwingflap1.ogg');
			assert.deepEqual([music.is_silent, music.loudness, music.silence], [true, undefined, undefined]);
			assert.deepEqual([flap.is_silent, flap.peak], [undefined, -6]);
			assert.deepEqual(flap.silence, { start: 0.045, end: 0.028 });
			assert.ok(flap.loudness < flap.peak && flap.loudest >= flap.loudness);
			assert.deepEqual(decoded, [music, flap].map(({ channels, sample_rate, file_size }) => [channels, sample_rate, file_size]));
		} finally {
			delete globalThis.OfflineAudioContext;
		}

		const [music] = await describe('sound/music/zonemusic/forest/dayforest01.mp3');
		assert.ok(music.seconds > 10 && !('loudness' in music) && !('is_silent' in music));
	});

	test('sounds of places are those of what they are in, unless they have their own', async () => {
		const get_uses = ({ sounds }) => Object.fromEntries(sounds.map(({ use, sound, from }) => [use, { sound, from }]));

		const forest = await call('list_sounds', { place: 'Elwynn Forest' });
		assert.deepEqual([forest.place.id, forest.place.part_of], [12, undefined]);
		assert.deepEqual(forest.sounds.find(({ use }) => use === 'Music').files.items[0].file, 'sound/music/zonemusic/forest/dayforest01.mp3');
		assert.ok(forest.inside.total > 5 && forest.inside.items.every(({ places, files }) => places.total > 0 && files.total > 0));

		const intro = 'Music when entering';
		const town = await call('list_sounds', { place: 'goldshire' });
		assert.equal(town.place.part_of, 'Elwynn Forest');
		assert.deepEqual(get_uses(town)[intro], { sound: get_uses(forest)[intro].sound, from: 'Elwynn Forest' });

		// the area has no sounds, but the building in it does.
		const inn = await call('list_sounds', { place: 'Lion\'s Pride Inn' });
		assert.match(inn.sounds.find(({ use }) => use === 'Music').files.items[0].file, /tavern/);
		assert.equal(get_uses(inn).Music.from, undefined);

		const hills = await call('list_sounds', { place: 394 });
		assert.ok('Music by day' in get_uses(hills) && 'Music by night' in get_uses(hills));

		await assert.rejects(call('list_sounds', { place: 'Grizzly Hills' }), ({ code, details }) => code === 'AMBIGUOUS' && details.places.items.some(({ id, map }) => id === 394 && map === 'Northrend'));
		await assert.rejects(call('list_sounds', { place: 'Grizly Hils' }), ({ code, details }) => code === 'NOT_FOUND' && details.suggestions.includes('Grizzly Hills'));
		await assert.rejects(call('list_sounds', { place: 'Goldshire', model: MURLOC }), { code: 'INVALID' });
		await assert.rejects(call('list_sounds'), { code: 'INVALID' });
	});

	test('sounds of positions are those of the ground below them', async () => {
		const list = async (map, position, params) => await call('list_sounds', { map, position, ...params });
		const get_kits = ({ sounds }, use = 'Music') => sounds.filter(sound => sound.use === use).map(({ sound }) => sound);

		// this is the same as for the name of the town.
		const town = await list('azeroth', [-9480, 63, 56]);
		assert.deepEqual([town.place.name, town.place.part_of, town.place.model], ['Goldshire', 'Elwynn Forest', undefined]);
		assert.deepEqual(town.sounds, (await call('list_sounds', { place: town.place.id })).sounds);

		// the inn is nearby, and only a position with a height can be in it.
		const has_inn = ({ nearby }) => nearby.items.some(({ use, places }) => use === 'Music' && places.items.includes('Lion\'s Pride Inn'));
		assert.ok(has_inn(town) && !has_inn(await list('azeroth', [-9480, 63, 56], { radius: 5 })));
		assert.equal((await list('azeroth', [-9465, 16])).place.name, 'Goldshire');

		const inn = await list('azeroth', [-9465, 16, 57]);
		assert.deepEqual([inn.place.name, inn.place.model], ['Lion\'s Pride Inn', 'world/wmo/azeroth/buildings/goldshireinn/goldshireinn.wmo']);
		assert.deepEqual(get_kits(inn), ['kit:4516']);
		assert.ok(inn.nearby.items.some(({ sound }) => sound === get_kits(town)[0]));

		// one city is inside of a mountain, and the other one floats above a forest.
		const forge = await list('azeroth', [-4798.8, -1107.5, 498.8]);
		assert.deepEqual([forge.place.name, forge.place.part_of], ['The Great Forge', 'City of Ironforge']);
		assert.ok(!forge.nearby.items.some(({ places }) => places.items.includes('Dun Morogh')));
		assert.equal((await list('northrend', [5805.2, 640, 647.8])).place.part_of, 'Dalaran');
		assert.equal((await list('northrend', [5805.2, 640, 166])).place.name, 'Forlorn Woods');

		await assert.rejects(list('stormwindjail', [0, 0, 0]), ({ code, details }) => code === 'INVALID' && details.building.file.endsWith('.wmo'));
		await assert.rejects(list('azeroth', [16000, 16000, 0]), { code: 'NOT_FOUND' });
		await assert.rejects(call('list_sounds', { position: [0, 0, 0] }), { code: 'INVALID' });
		await assert.rejects(call('list_sounds', { place: 'Goldshire', radius: 5 }), { code: 'INVALID' });
	});

	test('sounds of creatures and models have what plays them', async () => {
		const get_files = ({ sounds }, use) => sounds.filter(sound => sound.use === use).flatMap(({ files }) => files.items.map(({ file }) => path.posix.basename(file)));

		const ragnaros = await call('list_sounds', { creature: 11502 });
		assert.ok(get_files(ragnaros, 'Attack').includes('ragnarosattacka.ogg'));
		assert.deepEqual(get_files(ragnaros, 'Death'), ['ragnarosdeath.ogg']);

		const npc = await call('list_sounds', { creature: 77928 });
		assert.ok(npc.sounds.some(({ use, grounds, events }) => use === 'Footstep' && grounds.includes('Snow') && events.includes('Footstep $FSD')));

		// events are in the same animations as in the description of the model.
		const model = 'creature/gryphon/gryphon.m2';
		const gryphon = await call('list_sounds', { model });
		assert.deepEqual(gryphon.sounds.find(({ use }) => use === 'Wing flap').events, ['Wing Flap $WNG']);
		const { animations } = await call('describe_model', { model, details: true, limit: 500 });
		const names = animations.items.filter(({ events }) => events?.['Wing Flap $WNG']).map(({ name }) => name);
		assert.equal(gryphon.events['Wing Flap $WNG'].total, names.length);
		assert.ok(gryphon.events['Wing Flap $WNG'].items.every(name => names.includes(name)));

		const listed = new Set(gryphon.sounds.flatMap(({ files }) => files.items.map(({ file }) => file)));
		assert.ok(gryphon.similar.total > 10 && gryphon.similar.items.every(({ file }) => file.includes('gryphon') && !listed.has(file)));

		assert.deepEqual(get_files(await call('list_sounds', { model: 'world/generic/activedoodads/chest02/chest02.m2' }), 'Opening'), ['chestopen.ogg']);

		// no data table has the engine of this one.
		const trike = await call('list_sounds', { model: 'creature/goblintrike/goblintrike01.m2' });
		assert.deepEqual([trike.sounds, trike.similar.query], [[], 'goblintrike']);
		assert.ok(trike.similar.items.some(({ file }) => file.endsWith('veh_goblintrike_idle_loop_01.ogg')));

		// 0.05 up and down is as much as the game makes its engine vary.
		const { sounds: [rev, loop] } = await call('describe_sounds', { sounds: ['kit:21781', 'kit:21780'] });
		assert.deepEqual([rev.pitch, rev.pitch_variation, rev.loops], [undefined, { up: 0.05, down: 0.05 }, undefined]);
		assert.deepEqual([loop.pitch_variation, loop.loops], [undefined, true]);

		const city = await call('list_sounds', { model: 'world/wmo/azeroth/buildings/stormwind/stormwind.wmo', limit: 100 });
		assert.ok(city.inside.items.some(({ use, places }) => use === 'Music' && places.items.includes('Mage Quarter')));
	});

	test('sounds are exported as they are in the game', async () => {
		// the Blender extension can still import what was exported before.
		const { LAST_EXPORT } = require_source('constants');
		const last_export = fs.existsSync(LAST_EXPORT) && fs.readFileSync(LAST_EXPORT, 'utf8');

		const [mp3, ogg] = ['sound/music/zonemusic/forest/dayforest01.mp3', 'sound/ambience/zoneambience/forestnormalday.ogg'];
		const report = await call('export_sounds', { sounds: ['kit:2523', mp3, ogg, 'kit:999999999', MURLOC], folder: 'sounds' });
		assert.deepEqual([report.exported, report.failed], [4, 2]);

		const results = new Map(report.results.filter(({ ok }) => ok).map(result => [result.file, result]));
		assert.equal(results.get(mp3).sound, 'kit:2523');
		assert.deepEqual([results.get(mp3).format, results.get(ogg).format], ['MP3', 'OGG']);

		for (const { file_data_id, output, file_size } of results.values()) {
			const data = (await core.view.casc.getFile(file_data_id)).readBuffer(undefined, false);
			assert.equal(data.length, file_size);
			assert.ok(data.equals(fs.readFileSync(output)));
		}

		assert.equal(results.get(ogg).output, path.join(directory, 'sounds', ogg));
		assert.equal(fs.existsSync(LAST_EXPORT) && fs.readFileSync(LAST_EXPORT, 'utf8'), last_export);

		const [again] = (await call('export_sounds', { sounds: [ogg], folder: 'sounds', overwrite: false })).results;
		assert.equal(again.already_existed, true);
	});

	test('sounds are exported to folders and names of the caller', async () => {
		const ogg = 'sound/ambience/zoneambience/forestnormalday.ogg';
		const sounds = [
			{ sound: 'kit:2523', folder: 'forest/Day Music', name: 'Day.ogg' },
			{ sound: 'kit:2523', folder: 'forest/Day Music', name: 'Day' },
			{ sound: ogg, folder: 'wind' },
			{ sound: ogg, folder: 'wind/' },
			{ sound: ogg, name: 'wind' },
			ogg,
			{ sound: ogg, folder: '../outside' },
			{ sound: ogg, name: 'a/b.ogg' }
		];

		const { results, exported, failed } = await call('export_sounds', { sounds, folder: 'my sounds' });
		const files = results.filter(({ ok }) => ok).map(({ output }) => path.relative(path.join(directory, 'my sounds'), output).replaceAll('\\', '/'));
		const music = files.filter(file => file.startsWith('forest/'));

		assert.ok(music.length > 1);
		assert.deepEqual(music, music.map((_, index) => 'forest/Day Music/Day_' + (index + 1) + '.mp3'));
		assert.deepEqual(files.slice(music.length), ['wind/forestnormalday.ogg', 'wind.ogg', ogg]);
		assert.deepEqual([exported, failed], [files.length, 2]);
		assert.ok(results.filter(({ ok }) => !ok).every(({ error }) => error.code === 'INVALID'));
		assert.ok(files.every(file => fs.existsSync(path.join(directory, 'my sounds', file))));
	});

	test('files are identified by their ID or name', async () => {
		const { file_data_id } = await call('describe_texture', { texture: ICON });
		const { files } = await call('identify_files', { files: [file_data_id, ICON, 'unknown/' + file_data_id + '.blp', 'nothing.blp', 999999999] });

		const icon = { file: ICON, file_data_id, exists: true };
		assert.deepEqual(files, [icon, icon, icon, { file: 'nothing.blp', file_data_id: undefined, exists: false }, { file: undefined, file_data_id: 999999999, exists: false }]);
	});

	test('maps, zones and places can be found', async () => {
		const search = async (query, type) => (await call('search_maps', { query, type })).results;

		const [goldshire] = await search('goldshire', 'place');
		assert.equal(goldshire.map, 'azeroth');
		assert.equal(goldshire.tile, TILE);
		assert.ok(goldshire.nearby_tiles.includes('32_49'));

		const zone = (await search('elwynn forest', 'zone')).find(result => result.map === 'azeroth');
		assert.ok(zone.tiles.items.includes(TILE) && zone.tiles.total < 60);

		const azeroth = await call('describe_map', { map: 'azeroth', limit: 4096 });
		assert.deepEqual([azeroth.id, azeroth.name, azeroth.kind], [0, 'Eastern Kingdoms', 'world']);
		assert.ok(azeroth.tiles.items.includes(TILE) && azeroth.building === undefined);
		assert.deepEqual(await call('describe_map', { map: 0, limit: 4096 }), azeroth);

		await assert.rejects(call('describe_map', { map: 'azerot' }), error => error.code === 'NOT_FOUND' && error.details.suggestions.includes('azeroth'));
		await assert.rejects(call('describe_map', { map: 'karazhan' }), { code: 'AMBIGUOUS' });

		// dungeons without terrain are a building.
		const { building, tiles } = await call('describe_map', { map: 'stormwindjail' });
		assert.equal(tiles.total, 0);
		assert.equal((await call('describe_model', { model: building.file_data_id })).file, building.file);
		await assert.rejects(call('export_map_tiles', { map: 'stormwindjail', tiles: [TILE], format: 'OBJ' }), { code: 'INVALID' });
	});

	test('what is on a map can be described without exporting it', async () => {
		const describe = async params => await call('describe_map', { map: 'kalimdor', ...params });

		const { tiles } = await describe({ tiles: ['39_45', '38_45'] });
		assert.deepEqual([tiles.total, ...tiles.items.map(({ tile }) => tile)], [2, '39_45', '38_45']);

		// one is at the coast, and the other further inland.
		const [coast, inland] = tiles.items;
		assert.ok(coast.liquids.ocean > 0.3 && coast.liquids.ocean < 0.8 && coast.heights.min < 0);
		assert.deepEqual(inland.liquids, {});
		assert.ok(inland.heights.min > 0 && inland.heights.max < 200);

		for (const { textures } of tiles.items) {
			const covered = textures.reduce((sum, { coverage }) => sum + coverage, 0);
			assert.ok(Math.abs(covered - 1) < 0.01);
			assert.ok(textures.every(({ coverage }, i) => coverage > 0 && coverage <= (textures[i - 1]?.coverage ?? 1)));
			assert.equal((await call('describe_texture', { texture: textures[0].file })).file_data_id, textures[0].file_data_id);
		}

		// this is what the streets of Gadgetzan are made of, which is only a small part of the tile.
		const get_cracks = ({ textures }) => textures.find(({ file }) => file.includes('crackedground')).coverage;
		const { area } = await describe({ position: [-7177, -3785, 8.4], radius: 1 });
		assert.ok(area.tiles.length < 4 && area.doodads < coast.doodads / 10);
		assert.ok(get_cracks(area) > 4 * get_cracks(coast));

		await assert.rejects(describe({ tiles: ['39_45', '1_1'] }), error => error.code === 'NOT_FOUND' && error.message.includes('1_1'));
		await assert.rejects(describe({ tiles: ['39_45'], position: [-7177, -3785] }), { code: 'INVALID' });
		await assert.rejects(describe({ position: [16000, 16000] }), { code: 'NOT_FOUND' });
		await assert.rejects(call('describe_map', { map: 'stormwindjail', tiles: ['39_45'] }), { code: 'INVALID' });
	});

	test('map tiles are exported with what was asked for', async () => {
		const nothing = { buildings: false, doodads: false, game_objects: false, foliage: false, liquids: false };
		const export_tiles = params => call('export_map_tiles', { map: 'azeroth', tiles: [TILE], ...params });

		const report = await export_tiles({ tiles: [TILE, '0_0', TILE], format: 'OBJ', terrain_textures: 'LOD', folder: 'terrain', options: nothing });
		assert.deepEqual(report.results.map(result => [result.tile, result.ok]), [[TILE, true], ['0_0', false]]);
		assert.deepEqual(report.results[0].files.items.map(file => path.basename(file)).sort(), ['adt_31_49.mtl', 'adt_31_49.obj', 'tex_31_49.png']);
		assert.equal(report.results[1].error.code, 'NOT_FOUND');

		const objects = await export_tiles({ format: 'OBJ', terrain_textures: 'NONE', folder: 'objects', options: { ...nothing, buildings: true, building_doodads: false, liquids: true } });
		assert.deepEqual(get_missing_files(objects), []);
		const placements = fs.readFileSync(path.join(objects.directory, 'maps', 'azeroth', 'adt_31_49_ModelPlacementInformation.csv'), 'utf8');
		assert.ok(placements.includes(';wmo;') && !placements.includes(';m2;') && !placements.includes(';gobj;'));

		// the format of the maps tab makes no difference.
		core.view.config.exportMapFormat = 'BLEND';
		const raw = await export_tiles({ format: 'RAW', folder: 'raw', options: nothing });
		core.view.config.exportMapFormat = 'OBJ';
		assert.equal(path.basename(raw.results[0].output), 'azeroth_31_49.adt');
		assert.ok(raw.results[0].files.items.includes('maps/azeroth/azeroth.wdt'));

		await assert.rejects(export_tiles({ format: 'RAW', terrain_textures: 'LOD' }), { code: 'INVALID' });
		await assert.rejects(export_tiles({ format: 'OBJ', terrain_textures: 'BAKED_1K' }), { code: 'GPU_REQUIRED' });
	});

	test('files of map tiles are only replaced if this was asked for', async () => {
		const params = { map: 'azeroth', tiles: [TILE], format: 'OBJ', terrain_textures: 'ALPHA_MAPS', folder: 'kept', options: { buildings: false, doodads: false, game_objects: false, foliage: false, liquids: true } };
		const { directory } = await call('export_map_tiles', params);

		const files = fs.readdirSync(directory, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => path.join(entry.parentPath, entry.name));
		assert.ok(files.length > 256);
		for (const file of files)
			fs.writeFileSync(file, 'kept');

		const { results } = await call('export_map_tiles', { ...params, overwrite: false });
		assert.equal(results[0].already_existed, true);
		assert.deepEqual(files.filter(file => fs.readFileSync(file, 'utf8') !== 'kept'), []);
	});

	test('map tiles are exported to .blend files', async t => {
		const installs = await require_source('blender').find_supported_installations();
		if (installs.length === 0)
			return t.skip('Blender 5.0 or newer is not installed');

		const report = await call('export_map_tiles', { map: 'azeroth', tiles: [TILE, '32_49'], format: 'BLEND', terrain_textures: 'ALPHA_MAPS', folder: 'blend_map', options: { doodads: false, foliage: false } });
		assert.equal(report.exported, 2);
		assert.deepEqual(report.results.map(result => result.files.items), [['maps/azeroth/adt_31_49.blend'], ['maps/azeroth/adt_32_49.blend']]);
		assert.deepEqual(get_missing_files(report), []);
	});

	test('map tiles are exported to .glb files, where objects share their models', async () => {
		const options = { building_doodads: true, game_objects: true, liquids: true, foliage: true, collision: true };
		const params = { map: 'azeroth', format: 'GLB', terrain_textures: 'LOD', options };
		const report = await call('export_map_tiles', { ...params, tiles: [TILE], origin: 'tile', folder: 'glb_map' });

		const [{ output, files, contents, ok }] = report.results;
		assert.deepEqual([ok, files.items], [true, ['maps/azeroth/adt_31_49.glb']]);
		assert.deepEqual([report.north, report.options.simple_materials, report.ignored_options], ['-Y', true, ['foliage', 'collision']]);

		const { nodes, meshes, materials, images } = read_glb(path.join(report.directory, files.items[0]));
		assert.equal(path.basename(output), 'adt_31_49.glb');
		assert.deepEqual(nodes[0].extras, { wow_origin: report.origin });
		assert.deepEqual(nodes[0].children.map(index => nodes[index].name), ['Terrain', 'Liquids', 'Buildings', 'Doodads', 'Game Objects']);

		const used = nodes.flatMap(({ mesh }) => mesh ?? []);
		assert.equal(used.length, contents.objects);
		assert.equal(new Set(used).size, meshes.length);
		assert.ok(meshes.length * 5 < used.length);
		assert.equal(materials.length, contents.materials);
		assert.equal(new Set(images.map(({ name }) => name.toLowerCase())).size, images.length);

		// everything is there, except for models which are nothing but effects.
		const ids = nodes.flatMap(({ extras }) => extras?.wow_placement_id ?? extras?.wow_game_object_id ?? []);
		const { buildings, doodads, game_objects } = (await call('describe_map', { map: 'azeroth', tiles: [TILE] })).tiles.items[0];
		assert.equal(new Set(ids).size, ids.length);
		assert.ok(ids.length <= buildings + doodads + game_objects && ids.length > 0.98 * (buildings + doodads + game_objects));

		await assert.rejects(call('export_map_tiles', { ...params, tiles: [TILE], terrain_textures: 'ALPHA_MAPS' }), { code: 'INVALID' });

		// this is what the user chose for .blend files, which has to be baked for these.
		core.view.config.exportMapQuality = -1;
		await assert.rejects(call('export_map_tiles', { ...params, tiles: [TILE], terrain_textures: undefined }), { code: 'GPU_REQUIRED' });
		core.view.config.exportMapQuality = 4096;
	});

	test('parts of a map are the same in .glb and .blend files', async t => {
		const [install] = await require_source('blender').find_supported_installations();
		if (install === undefined)
			return t.skip('Blender 5.0 or newer is not installed');

		const options = { building_doodads: true, game_objects: true, liquids: true, foliage: false, collision: false, simple_materials: true };
		const params = { map: 'kalimdor', position: [-7177, -3785, 8.4], radius: 60, name: 'town', units: 'metres', front: '-Y', terrain_textures: 'LOD', options };
		const [glb, blend] = [await call('export_map_area', { ...params, format: 'GLB' }), await call('export_map_area', { ...params, format: 'BLEND' })];

		assert.deepEqual([glb, blend].map(({ output }) => path.basename(output)), ['town.glb', 'town.blend']);
		assert.equal(glb.contents.objects, blend.contents.objects);
		for (const corner of ['min', 'max'])
			assert.ok(glb.contents.bounds[corner].every((value, i) => Math.abs(value - blend.contents.bounds[corner][i]) < 0.01));

		// Blender itself reads them, also with the extension, and removes nothing but repeated triangles.
		const args = ['--background', '--factory-startup', '--python-exit-code', '1', '--python-expr', LIST_IMPORTED, '--', path.join(ROOT, 'addons', 'blender'), glb.output, blend.output];
		const { stdout } = await promisify(execFile)(install.executable, args, { maxBuffer: 64 * 1024 * 1024 });
		const [imported, created] = stdout.split('\n').filter(line => line.startsWith('PLACED ')).map(line => new Map(JSON.parse(line.substring(7))));

		assert.ok(created.size > 100);
		assert.deepEqual([...imported.keys()].sort(), [...created.keys()].sort());
		for (const [id, { triangles, corners }] of created) {
			assert.equal(imported.get(id).triangles, triangles);
			assert.ok(corners.every((value, i) => Math.abs(value - imported.get(id).corners[i]) < 0.001), id + ' is not in the same place');
		}
	});

	test('the ground looks the same in Blender with a single alpha map for the tile', async t => {
		const [install] = await require_source('blender').find_supported_installations();
		if (install === undefined)
			return t.skip('Blender 5.0 or newer is not installed');

		// the ground of Harandar has more layers than fit into one image.
		const nothing = { buildings: false, doodads: false, game_objects: false, foliage: false, liquids: false };
		const files = [];
		const { config } = core.view;
		const previous = config.splitAlphaMaps;
		try {
			for (const is_split of [true, false]) {
				config.splitAlphaMaps = is_split;
				const report = await call('export_map_tiles', { map: '2694', tiles: ['30_31'], format: 'OBJ', terrain_textures: 'ALPHA_MAPS', folder: 'alpha_maps_' + is_split, options: nothing });
				files.push(report.results[0].output);
			}
		} finally {
			config.splitAlphaMaps = previous;
		}

		assert.ok(fs.existsSync(path.join(path.dirname(files[1]), 'tex_30_31_1.png')));
		assert.ok(!fs.existsSync(path.join(path.dirname(files[1]), 'tex_30_31_2.png')));

		// a single texture for the tile must not end before its edges, which would be a line between tiles.
		const simple = await call('export_map_tiles', { map: 'azeroth', tiles: [TILE], format: 'OBJ', terrain_textures: 'LOD', folder: 'edges', options: nothing });
		files.push(simple.results[0].output);

		const args = ['--background', '--factory-startup', '--python-exit-code', '1', '--python-expr', LIST_TERRAIN, '--', path.join(ROOT, 'addons', 'blender'), ...files];
		const { stdout } = await promisify(execFile)(install.executable, args, { maxBuffer: 64 * 1024 * 1024 });
		const [split, whole, single] = stdout.split('\n').filter(line => line.startsWith('TERRAIN ')).map(line => JSON.parse(line.substring(8)));

		assert.deepEqual(split.warnings, []);
		assert.ok(new Set(split.looks.map(([, look]) => look)).size > 100);
		assert.deepEqual(whole, split);
		assert.deepEqual(single.edges, ['EXTEND']);
	});

	test('normals of terrain fit its triangles', async () => {
		// a tile with mountains, as mistakes make no difference where it is flat.
		const nothing = { buildings: false, doodads: false, game_objects: false, foliage: false, liquids: false };
		const report = await call('export_map_tiles', { map: 'kalimdor', tiles: ['39_45'], format: 'OBJ', terrain_textures: 'NONE', folder: 'normals', options: nothing });

		const records = { v: [], vn: [], f: [] };
		for (const line of fs.readFileSync(report.results[0].output, 'utf8').split('\n')) {
			const [type, ...values] = line.trim().split(' ');
			records[type]?.push(values.map(parseFloat));
		}

		const subtract = (a, b) => a.map((value, i) => value - b[i]);
		const cross = ([ax, ay, az], [bx, by, bz]) => [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
		const get_cosine = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0) / (Math.hypot(...a) * Math.hypot(...b));

		const cosines = records.f.map(indices => {
			const [a, b, c] = indices.map(index => records.v[index - 1]);
			const normal = cross(subtract(b, a), subtract(c, a));
			return Math.min(...indices.map(index => get_cosine(records.vn[index - 1], normal)));
		});

		// it has a few sharp edges, where a normal is for triangles in very different directions.
		assert.ok(cosines.length > 60000 && cosines.every(Number.isFinite));
		assert.ok(cosines.filter(cosine => cosine < 0.5).length < 10);
	});

	test('map tiles in .blend files have the collision of what is on them', async t => {
		const [install] = await require_source('blender').find_supported_installations();
		if (install === undefined)
			return t.skip('Blender 5.0 or newer is not installed');

		const files = [];
		for (const collision of [true, false]) {
			const options = { collision, textures: false, doodads: false, foliage: false, liquids: false, buildings: true, building_doodads: true, game_objects: true };
			const report = await call('export_map_tiles', { map: 'azeroth', tiles: [TILE], format: 'BLEND', terrain_textures: 'NONE', folder: 'collision_' + collision, options });
			files.push(report.results[0].output);
		}

		const args = ['--background', '--factory-startup', '--python-exit-code', '1', '--python-expr', LIST_OBJECTS, '--', path.join(ROOT, 'addons', 'blender'), ...files];
		const { stdout } = await promisify(execFile)(install.executable, args, { maxBuffer: 64 * 1024 * 1024 });
		const [complete, plain, imported] = stdout.split('\n').filter(line => line.startsWith('OBJECTS ')).map(line => JSON.parse(line.substring(8)));

		const is_collision = object => object.mesh.endsWith('_Collision');
		const collision = complete.filter(is_collision);
		assert.ok(collision.length > 100);
		assert.ok(new Set(collision.map(object => object.mesh)).size < collision.length);
		assert.ok(collision.every(object => object.collections.join() === 'Collision' && object.is_at_parent && !object.is_visible && !object.is_rendered));

		assert.deepEqual(complete.filter(object => !is_collision(object)), plain);
		assert.ok(plain.every(object => object.is_visible));
		assert.deepEqual(imported, complete);
	});

	test('objects at the edge of map tiles are only in one .blend file, and parts of a map are a single one', async t => {
		const [install] = await require_source('blender').find_supported_installations();
		if (install === undefined)
			return t.skip('Blender 5.0 or newer is not installed');

		// Gadgetzan is on both tiles.
		const params = { map: 'kalimdor', terrain_textures: 'NONE', options: { collision: true, textures: false, building_doodads: true, foliage: true } };
		const position = [-7177, -3785, 8.4];
		const export_tiles = format => call('export_map_tiles', { ...params, tiles: ['39_45', '38_45'], format, folder: 'edge_' + format });

		const placements = (await export_tiles('OBJ')).results.flatMap(({ output }) => {
			const [header, ...rows] = fs.readFileSync(output.replace('.obj', '_ModelPlacementInformation.csv'), 'utf8').trim().split('\n').map(line => line.trim().split(';'));
			return rows.map(row => Object.fromEntries(header.map((name, i) => [name, row[i]])));
		});

		const { results } = await export_tiles('BLEND');
		const area = await call('export_map_area', { ...params, position, radius: 100, name: 'Gadgetzan: Center?', folder: 'area' });
		assert.deepEqual([area.tiles, area.origin, area.north], [['38_45', '39_45'], position, '-Y']);
		assert.match(area.output, /Gadgetzan ?Center\.blend$/);

		// these are known without exporting them.
		const count_objects = ({ buildings, doodads, game_objects }) => buildings + doodads + game_objects;
		const described = (await call('describe_map', { map: 'kalimdor', tiles: ['39_45', '38_45'] })).tiles.items.map(count_objects);
		const described_area = count_objects((await call('describe_map', { map: 'kalimdor', position, radius: 100 })).area);

		const args = ['--background', '--factory-startup', '--python-exit-code', '1', '--python-expr', LIST_OBJECTS, '--', path.join(ROOT, 'addons', 'blender'), area.output, ...results.map(result => result.output)];
		const { stdout } = await promisify(execFile)(install.executable, args, { maxBuffer: 64 * 1024 * 1024 });
		const [area_objects, ...tile_objects] = stdout.split('\n').filter(line => line.startsWith('OBJECTS ')).map(line => JSON.parse(line.substring(8)));
		const imported = tile_objects.pop();

		const get_key = ({ source }) => source.wow_placement_id ?? (source.wow_game_object_id && 'game object ' + source.wow_game_object_id);
		const get_placed = objects => new Map(objects.filter(get_key).map(object => [get_key(object), object]));
		const all_objects = tile_objects.flat();
		const placed = get_placed(all_objects);

		// OBJ files list everything that is on a tile, but no object is in two .blend files.
		const ids = placements.map(row => row.Type === 'gobj' ? 'game object ' + row.ModelId : Number(row.ModelId));
		assert.ok(ids.length > new Set(ids).size + 10);
		assert.deepEqual([...placed.keys()].sort(), [...new Set(ids)].sort());
		assert.equal(all_objects.filter(get_key).length, placed.size);

		for (const [i, row] of placements.entries()) {
			const { source, mesh } = placed.get(ids[i]);
			assert.deepEqual([source.wow_file, source.wow_file_data_id], [row.SourceFile, Number(row.FileDataID)]);
			assert.ok(mesh.toLowerCase().startsWith(path.basename(row.SourceFile).replace(/\.\w+$/, '')));
		}

		// furniture has no place on the map of its own, and neither have plants.
		assert.ok(all_objects.some(({ source }) => source.wow_file && get_key({ source }) === undefined));

		assert.deepEqual(tile_objects.map(objects => objects.filter(get_key).length), described);

		const area_placed = get_placed(area_objects);
		assert.equal(area_placed.size, described_area);

		// plants are not part of these numbers, and collision has its own.
		const is_counted = ({ name, collections, mesh }) => mesh !== null && !name.startsWith('Foliage_') && !collections.includes('Collision');
		assert.equal(area.contents.objects, area_objects.filter(is_counted).length);
		assert.ok(area.contents.triangles > area.contents.collision_triangles && area.contents.collision_triangles > 1000);
		const get_distance = object => Math.hypot(object.position[0] - position[1], object.position[1] + position[0]);
		assert.ok(area_placed.size > 300 && area_placed.size < placed.size / 2);
		for (const [key, object] of placed) {
			const moved = area_placed.get(key);
			assert.ok(moved !== undefined || get_distance(object) > 100);

			const [x, y, z] = object.position;
			moved?.position.forEach((value, axis) => assert.ok(Math.abs(value - [x - position[1], y + position[0], z - position[2]][axis]) < 1e-2));
		}

		// both tiles share the same collections, which also stay as they are when the file is imported.
		assert.deepEqual([...new Set(area_objects.flatMap(object => object.collections))].sort(), ['Collision', 'Doodads', 'GadgetzanCenter', 'GameObjects', 'WMOs']);
		assert.ok(area_objects.every(({ collections, is_visible }) => is_visible !== (collections[0] === 'Collision')));
		assert.deepEqual(imported, area_objects);

		// nothing is left behind if it is cancelled.
		const controller = new AbortController();
		const on_progress = ({ message }) => message.includes('doodads') && controller.abort();
		const cancelled = await call('export_map_area', { ...params, position, radius: 100, name: 'cancelled', folder: 'area' }, { on_progress, signal: controller.signal });
		assert.deepEqual([cancelled.is_cancelled, cancelled.output], [true, undefined]);
		assert.ok(!fs.existsSync(path.join(path.dirname(area.output), 'cancelled.blend')));

		await assert.rejects(call('export_map_area', { ...params, position: [16000, 16000], radius: 100 }), { code: 'NOT_FOUND' });
		await assert.rejects(call('export_map_area', { ...params, position, radius: 5000 }), { code: 'INVALID' });
		await assert.rejects(call('export_map_area', { ...params, position, radius: 100, name: '..' }), { code: 'INVALID' });
		await assert.rejects(call('export_map_area', { ...params, map: 'stormwindjail', position, radius: 100 }), { code: 'INVALID' });
	});

	test('models and map tiles only differ in their units, front and origin', async t => {
		const [install] = await require_source('blender').find_supported_installations();
		if (install === undefined)
			return t.skip('Blender 5.0 or newer is not installed');

		// this tile has shading, which depends on where vertices are on the map.
		const export_tile = params => call('export_map_tiles', { map: 'kalimdor', tiles: ['0_0', '39_45'], format: 'BLEND', terrain_textures: 'ALPHA_MAPS', ...params });
		const export_models = params => call('export_models', { models: [{ model: MURLOC }, { model: FARM, doodad_sets: ['Set_A'] }], format: 'BLEND', ...params, options: { animations: true, attachments: true, particles: true, cameras: true, collision: true } });
		const get_files = ({ results }) => results.filter(result => result.ok).map(result => result.output);

		const metres = { units: 'metres', front: '+Y', folder: 'space_metres' };
		const original_tile = await export_tile({ folder: 'space' });
		const tile = await export_tile({ ...metres, origin: 'tile' });
		const files = [...get_files(await export_models({ folder: 'space' })), ...get_files(original_tile)];
		const converted = [...get_files(await export_models(metres)), ...get_files(tile)];

		assert.deepEqual([original_tile.units, original_tile.front, original_tile.north, original_tile.origin], ['yards', '+X', '-Y', [0, 0, 0]]);
		assert.deepEqual([tile.units, tile.front, tile.north, tile.ignored_options], ['metres', '+Y', '+X', undefined]);
		assert.deepEqual(tile.origin.map(Math.round), [-7200, -4000, 0]);

		const script = path.join(ROOT, 'tests', 'compare_space.py');
		await Promise.all(files.map(async (file, i) => {
			const args = ['--background', '--factory-startup', '--python-exit-code', '1', '--python', script, '--', i === 2 ? '1e-3' : '1e-5', file, converted[i]];
			const { stdout } = await promisify(execFile)(install.executable, args);
			const { units, front, origin, compared, colored, missing, wrong, examples } = JSON.parse(stdout.match(/^SPACE (.+)$/m)[1]);

			assert.deepEqual([units, front], ['metres', '+Y']);
			assert.deepEqual(origin.map(value => Math.round(value) + 0), i === 2 ? [-4000, 7200, 0] : [0, 0, 0]);
			assert.ok(compared > 50 && (i === 0 || colored > 0));
			assert.deepEqual([missing, wrong, examples], [[], 0, []]);
		}));
	});

	test('collision of buildings has the units of its .glb file, but .obj files always have those of the game', async () => {
		const read_vertices = file => fs.readFileSync(file, 'utf8').split('\n').filter(line => line.startsWith('v ')).map(line => line.trim().split(' ').slice(1).map(Number));
		const export_farm = (format, folder, params) => call('export_models', { models: [{ model: FARM }], format, folder, ...params, options: { collision: true } });
		const get_collision = report => read_vertices(report.results[0].output.replace(/\.\w+$/, '.phys.obj'));

		const original = get_collision(await export_farm('GLB', 'units'));
		const converted = get_collision(await export_farm('GLB', 'units_metres', { units: 'metres', front: '-Y' }));
		assert.ok(original.length > 100 && converted.length === original.length);
		original.forEach(([x, y, z], i) => [-z, y, x].forEach((value, axis) => assert.ok(Math.abs(value * 0.9144 - converted[i][axis]) < 1e-5)));

		const report = await export_farm('OBJ', 'units_obj', { units: 'metres' });
		assert.deepEqual([report.units, report.ignored_options], ['yards', ['units']]);
		assert.deepEqual(get_collision(report), original);

		await assert.rejects(call('export_map_tiles', { map: 'azeroth', tiles: [TILE], format: 'BLEND', terrain_textures: 'NONE', origin: 'here' }), { code: 'INVALID' });
		await assert.rejects(call('export_map_tiles', { map: 'azeroth', tiles: [TILE], format: 'BLEND', terrain_textures: 'NONE', origin: [1] }), { code: 'INVALID' });
	});

	test('creatures have their own skin and name', async () => {
		const { creatures } = await call('search_creatures', { query: 'baby murloc' });
		const [first, second] = creatures;
		const [a, b] = [await call('describe_creature', { creature: first.id }), await call('describe_creature', { creature: second.name })];
		assert.equal(a.model.file, b.model.file);
		assert.notEqual(a.skin.name, b.skin.name);

		const report = await call('export_creatures', { creatures: [{ creature: first.id }, { creature: second.name }], format: 'OBJ' });
		assert.deepEqual(get_missing_files(report), []);
		assert.deepEqual(report.results.map(result => result.skin), [a.skin.name, b.skin.name]);
		assert.ok(report.results[0].output.includes(first.name.replaceAll(' ', '')));
	});

	test('only creatures have a size in the game', async () => {
		const DBCreatures = require_source('db/caches/DBCreatures');
		const DBCreatureList = require_source('db/caches/DBCreatureList');
		await call('search_creatures', { query: 'murloc' });

		const { id } = [...DBCreatureList.get_all_creatures().values()].find(({ displayID }) => {
			const info = DBCreatures.getDisplayInfo(displayID);
			return info?.scale >= 1.5 && !(info.extendedDisplayInfoID > 0) && DBCreatures.getCreatureDisplaysByFileDataID(DBCreatures.getFileDataIDByDisplayID(displayID));
		});

		const [scaled, plain] = [true, false].map(creature_scale => ({ creatures: [{ creature: id }], format: 'GLB', folder: 'scale_' + creature_scale, options: { creature_scale } }));
		const [a, b] = [await call('export_creatures', scaled), await call('export_creatures', plain)];
		assert.deepEqual([a.options.creature_scale, b.options.creature_scale], [true, false]);
		assert.notDeepEqual(fs.readFileSync(a.results[0].output), fs.readFileSync(b.results[0].output));

		// it depends on the creature, so there is none for models.
		await assert.rejects(call('export_models', { models: [{ model: MURLOC }], format: 'GLB', options: { creature_scale: true } }), { code: 'INVALID' });
	});

	test('creatures without a name can be used by what they look like', async () => {
		const DBCreatureList = require_source('db/caches/DBCreatureList');
		const { creatures } = await call('search_creatures', { query: 'baby murloc' });
		const known = await call('describe_creature', { creature: 'display:' + creatures[0].display_id });
		assert.deepEqual([known.name, known.display_id], [creatures[0].name, creatures[0].display_id]);

		// none of these are in the list already, and all of them have a model.
		const unknown = DBCreatureList.get_unknown_creatures();
		const known_ids = new Set([...DBCreatureList.get_all_creatures().values()].map(creature => creature.displayID));
		assert.ok(unknown.length > 1000 && unknown.every(({ id, displayID }) => id === 'display:' + displayID && !known_ids.has(displayID)));

		const DBCreatures = require_source('db/caches/DBCreatures');
		const [first, second] = unknown.filter(({ displayID }) => {
			const file_data_id = DBCreatures.getFileDataIDByDisplayID(displayID);
			return !(DBCreatures.getDisplayInfo(displayID).extendedDisplayInfoID > 0) && file_data_id === DBCreatures.getFileDataIDByDisplayID(creatures[0].display_id);
		});

		const { results } = await call('export_creatures', { creatures: [first, second].map(({ id }) => ({ creature: id })), format: 'STL' });
		assert.deepEqual(results.map(({ ok, id }) => [ok, id]), [[true, first.id], [true, second.id]]);
		assert.deepEqual(results.map(({ output }) => path.basename(output)), [first, second].map(({ displayID }) => 'Unknowncreature' + displayID + '.stl'));

		await assert.rejects(call('describe_creature', { creature: 'display:0' }), { code: 'NOT_FOUND' });
	});

	test('creatures with the same name do not replace each other', async () => {
		const { creatures } = await call('search_creatures', { query: 'jaina proudmoore', limit: 500 });
		const [first] = creatures;
		const second = creatures.find(creature => creature.name === first.name && creature.display_id !== first.display_id && !creature.is_npc);

		await assert.rejects(call('describe_creature', { creature: first.name }), { code: 'AMBIGUOUS' });

		const { results } = await call('export_creatures', { creatures: [{ creature: first.id }, { creature: second.id }], format: 'STL' });
		assert.ok(results.every(result => result.ok && result.output.endsWith('_' + result.id + '.stl')));
	});

	test('NPCs need the application', async () => {
		const { creatures } = await call('search_creatures', { query: 'guard' });
		const npc = creatures.find(creature => creature.is_npc);
		assert.ok((await call('describe_creature', { creature: npc.id })).equipment);

		const { results } = await call('export_creatures', { creatures: [{ creature: npc.id }], format: 'GLB' });
		assert.equal(results[0].error.code, 'GPU_REQUIRED');
	});

	test('items and sets of armor can be found', async () => {
		const search = params => call('search_items', params);
		const { items, sets } = await search({ query: 'thunderfury blade' });
		assert.partialDeepStrictEqual(items.items.find(({ item }) => item === 19019), { name: 'Thunderfury, Blessed Blade of the Windseeker', slot: 'Main-hand', quality: 'Legendary' });
		assert.equal(sets.total, 0);

		// sets are also found by where they are from.
		assert.ok((await search({ query: 'blackwing lair' })).sets.items.some(({ name }) => name === 'Judgment Armor'));
		assert.ok((await search({ query: 'judgment crown' })).items.items.some(({ slot }) => slot === 'Head'));

		const shoulders = await search({ query: 'judgment', slot: 'Shoulder' });
		assert.ok(shoulders.items.total > 0 && shoulders.items.items.every(({ slot }) => slot === 'Shoulder'));
		assert.equal(shoulders.sets.total, 0);
	});

	test('characters can be described', async () => {
		const { races, classes } = await call('describe_characters', {});
		assert.ok(races.length > 25 && races.filter(race => !race.npc_only).length > 20);
		assert.equal(new Set(races.filter(race => !race.npc_only).map(({ name }) => name)).size, races.filter(race => !race.npc_only).length);
		assert.equal(classes.length, 13);

		const { options } = await call('describe_characters', { race: 'night elf', sex: 'female' });
		assert.ok(options.every(({ choices }) => choices.length > 1));

		const blindfold = options.find(({ name }) => name === 'Blindfold');
		assert.equal(blindfold.choices.at(-1).class, 'Demon Hunter');

		await assert.rejects(call('describe_characters', { race: 'night elf' }), { code: 'INVALID' });
		await assert.rejects(call('describe_characters', { race: 'nightelf', sex: 'male' }), error => error.code === 'NOT_FOUND' && error.details.suggestions.includes('Night Elf'));
	});

	test('artifact weapons have their quiver on the back and their book at the belt', async () => {
		await call('describe_characters', { race: 'Human', sex: 'male' });
		const ItemModels = require_source('db/caches/DBItemModels');
		const listfile = require_source('casc/listfile');
		const { get_attachment_id, ATTACHMENT_ID } = require_source('wow/EquipmentSlots');

		const get_models = display_id => {
			const { models, modelIndices, modelTypes } = ItemModels.getDisplayData(display_id, 1, 0);
			return models.map((id, i) => [listfile.getByID(id).match(/[^/]+(?=_artifact)/)[0], get_attachment_id(16, modelIndices[i], modelTypes[i])]);
		};

		// Thas'dorah and The Silver Hand.
		assert.deepEqual(get_models(155891), [['bow_1h', ATTACHMENT_ID.HAND_RIGHT], ['quiver', ATTACHMENT_ID.SHEATH_MAIN_HAND]]);
		assert.deepEqual(get_models(158894), [['mace_2h', ATTACHMENT_ID.HAND_RIGHT], ['offhand_1h', ATTACHMENT_ID.BELT_BUCKLE]]);
	});

	test('Gilneans have eyes and hair, although some or all of their options have no textures for them', async () => {
		const CharacterCustomization = require_source('db/caches/DBCharacterCustomization');
		const listfile = require_source('casc/listfile');
		await call('describe_characters', { race: 'Gilnean', sex: 'female' });

		const get_textures = (race_id, sex, choices) => {
			const layout_id = CharacterCustomization.get_texture_layout_id(CharacterCustomization.get_chr_model_id(race_id, sex));
			return CharacterCustomization.get_active_materials(layout_id, choices).map(({ material }) => listfile.getByID(material.FileDataID));
		};

		for (const sex of [0, 1]) {
			const textures = get_textures(23, sex, []);
			assert.equal(textures.length, 1);
			assert.match(textures[0], /^character\/human\/eyes/);
			assert.deepEqual(get_textures(1, sex, []), []);
			assert.deepEqual(get_textures(22, sex, []), []);
		}

		// four hair styles of males have no texture of their own.
		const [style, color] = ['Hair Style', 'Hair Color'].map(name => CharacterCustomization.get_options_for_model(CharacterCustomization.get_chr_model_id(23, 0)).find(e => e.label === name));
		const colors = CharacterCustomization.get_choices_for_option(color.id).slice(0, 5);
		for (const { id } of CharacterCustomization.get_choices_for_option(style.id)) {
			const hair = colors.map(choice => get_textures(23, 0, [{ optionID: style.id, choiceID: id }, { optionID: color.id, choiceID: choice.id }]).filter(file => /^character\/human\/hair/.test(file)));
			assert.ok(hair.every(files => files.length === 1), JSON.stringify(hair));
			assert.equal(new Set(hair.flat()).size, colors.length);
		}
	});

	test('random characters fit together, and are the same for a seed and for their description', async () => {
		await call('describe_characters', {});
		const { create_character } = require_source('api/characters');
		const { get_conflicts } = require_source('wow/random-appearance');
		const get_equipment = ({ equipment }) => [...equipment].map(([slot, { display_id, item_id }]) => [slot, display_id, item_id]).sort((a, b) => a[0] - b[0]);
		const get_choices = ({ customization_choices }) => customization_choices.map(({ optionID, choiceID }) => optionID + ':' + choiceID).sort();

		for (let seed = 0; seed < 60; seed++) {
			const { look, details, file } = await create_character({ seed });
			assert.deepEqual((await create_character({ seed })).look, look);
			assert.ok(file.endsWith('_' + seed), file);
			assert.ok(details.customization.length > 0 && details.equipment.length > 3, JSON.stringify(details));
			assert.deepEqual(get_conflicts(new Map(look.customization_choices.map(({ optionID, choiceID }) => [optionID, choiceID])), look.layout_id), []);

			// everything that was random is in the result, and can be used as parameters.
			const { race, sex, customization, equipment } = details;
			const described = await create_character({
				race, sex, class: details.class, other_equipment: 'NONE',
				customization: customization.map(({ option, choice }) => ({ option, choice })),
				equipment: equipment.map(({ slot, item, version }) => ({ item, version, ...(/^(Main|Off|Shoulder)/.test(slot) && { slot }) }))
			});

			assert.deepEqual(described.details.equipment, equipment);
			assert.deepEqual(get_equipment(described.look), get_equipment(look));
			assert.deepEqual(get_choices(described.look), get_choices(look));
		}

		const races = new Set();
		for (let seed = 0; seed < 60; seed++)
			races.add((await create_character({ seed, other_equipment: 'NONE' })).details.race);

		assert.ok(races.size > 15);

		// with only a class, players could choose the same race.
		const demon_hunters = new Set();
		for (let seed = 0; seed < 30; seed++)
			demon_hunters.add((await create_character({ seed, class: 'Demon Hunter', other_equipment: 'NONE' })).details.race);

		assert.deepEqual([...demon_hunters].sort(), ['Blood Elf', 'Night Elf', 'Void Elf']);
	});

	test('characters are what was asked for', async () => {
		await call('describe_characters', {});
		const { create_character } = require_source('api/characters');
		const get_slots = ({ details }) => new Map(details.equipment.map(({ slot, item }) => [slot, item]));

		const dwarf = await create_character({ race: 'dwarf', sex: 'male', equipment: [19019], empty_slots: ['Head'], name: 'Magni: 2' });
		assert.deepEqual([dwarf.details.race, dwarf.details.sex, dwarf.name, dwarf.file], ['Dwarf', 'male', 'Magni: 2', 'characters/Magni 2']);
		assert.equal(get_slots(dwarf).get('Main-hand'), 19019);
		assert.ok(!get_slots(dwarf).has('Off-hand') && !get_slots(dwarf).has('Head') && get_slots(dwarf).has('Chest'));

		// a class can also be known from what it looks like.
		const { options } = await call('describe_characters', { race: 'Night Elf', sex: 'female' });
		const { choices } = options.find(({ name }) => name === 'Blindfold');
		const customization = [{ option: 'Blindfold', choice: choices.at(-1).id }];
		const blindfolded = await create_character({ race: 'Night Elf', sex: 'female', customization, equipment: [19019, 19019], other_equipment: 'NONE' });
		assert.equal(blindfolded.details.class, 'Demon Hunter');
		assert.ok(blindfolded.look.customization_choices.some(({ choiceID }) => choiceID === choices.at(-1).id));
		assert.deepEqual([...get_slots(blindfolded)], [['Main-hand', 19019], ['Off-hand', 19019]]);

		const { sets } = await call('search_items', { query: 'judgment armor' });
		const paladin = await create_character({ race: 'Human', sex: 'male', equipment: [sets.items[0].set] });
		assert.equal(paladin.details.equipment.filter(({ name }) => name.startsWith('Judgment')).length, sets.items[0].slots + 1);

		// without feet of flesh, there is nothing to wear on them.
		const mechagnome = await create_character({ race: 'Mechagnome', sex: 'male', equipment: [sets.items[0].set] });
		assert.ok(!get_slots(mechagnome).has('Feet') && get_slots(mechagnome).has('Chest'));

		for (const [params, code] of [
			[{ race: 'Dwarf', customization: [{ option: 'Face', choice: 1 }] }, 'INVALID'],
			[{ race: 'Dwarf', sex: 'male', customization: [{ option: 'Horns', choice: 1 }] }, 'NOT_FOUND'],
			[{ equipment: [19019, 19019, 19019] }, 'INVALID'],
			[{ equipment: [{ item: 19019, slot: 'Head' }] }, 'INVALID'],
			[{ equipment: [{ item: 19019, version: 99 }] }, 'INVALID'],
			[{ equipment: ['Hearthstone'] }, 'NOT_FOUND'],
			[{ equipment: ['set:999999'] }, 'NOT_FOUND'],
			[{ class: 'Bard' }, 'NOT_FOUND']
		])
			await assert.rejects(create_character(params), { code }, JSON.stringify(params));
	});

	test('models of items are where they belong', async () => {
		await call('describe_characters', {});
		const DBItemModels = require_source('db/caches/DBItemModels');
		const { ATTACHMENT_ID, get_attachment_id } = require_source('wow/EquipmentSlots');
		const get_places = (item_id, slot_id, side, version) => DBItemModels.getItemDisplay(item_id, 1, 0, version, side).modelIndices.map(index => get_attachment_id(slot_id, index));

		// items have up to two models, but often only the second one. Those without a place are for the whole body.
		const { HELMET, BELT_BUCKLE, BACK, SHOULDER_LEFT, SHOULDER_RIGHT } = ATTACHMENT_ID;
		assert.deepEqual([get_places(171324, 1), get_places(190488, 1), get_places(148001, 1)], [[HELMET, undefined], [HELMET], [undefined]]);
		assert.deepEqual([get_places(84354, 6), get_places(139228, 6, undefined, 3), get_places(144570, 6)], [[BELT_BUCKLE], [BELT_BUCKLE, undefined], [undefined]]);
		assert.deepEqual([get_places(171333, 15), get_places(174361, 15)], [[undefined], [BACK]]);

		// Herod only had one shoulder.
		assert.deepEqual([get_places(1445, 3), get_places(1445, 3, 'left'), get_places(1445, 30, 'right')], [[SHOULDER_LEFT, SHOULDER_RIGHT], [SHOULDER_LEFT], [SHOULDER_RIGHT]]);
		assert.deepEqual([get_places(7718, 3), get_places(7718, 3, 'left'), get_places(7718, 30, 'right')], [[SHOULDER_RIGHT], [], [SHOULDER_RIGHT]]);
	});

	test('faces have the shape which is made for the model of the character', async () => {
		await call('describe_characters', {});
		const DBCharacterCustomization = require_source('db/caches/DBCharacterCustomization');
		const { update_face_shape } = require_source('ui/character-model');
		const M2Loader = require_source('3D/loaders/M2Loader');
		const SKELLoader = require_source('3D/loaders/SKELLoader');

		// without WebGL, this is all of the renderer that matters here
		const get_shapes = async (race_id, sex, upright_model_id) => {
			const chr_model_id = DBCharacterCustomization.get_chr_model_id(race_id, sex);
			const model_id = upright_model_id ?? DBCharacterCustomization.get_model_file_data_id(chr_model_id);
			const m2 = new M2Loader(await core.view.casc.getFile(model_id));
			await m2.load();

			const skelLoader = new SKELLoader(await core.view.casc.getFile(m2.skeletonFileID));
			await skelLoader.load();

			const face = DBCharacterCustomization.get_options_for_model(chr_model_id).find(({ label }) => label === 'Face');
			const shapes = [];

			for (const { id } of DBCharacterCustomization.get_choices_for_option(face.id)) {
				const renderer = { m2, skelLoader, childSkelLoader: null, bones: skelLoader.bones, shape: null, setShape: shape => renderer.shape = shape };
				await update_face_shape({ renderer, collection_renderers: new Map(), part_renderers: new Map() }, model_id, [{ optionID: face.id, choiceID: id }]);
				shapes.push(renderer.shape);
			}

			return { m2, skelLoader, shapes };
		};

		// every face of female humans has its own, which moves its skin by a few centimeters at most
		const human = await get_shapes(1, 1);
		const head = human.skelLoader.bones.find(({ boneID }) => boneID === 6).pivot;
		assert.ok(human.shapes.length > 20 && human.shapes.every(shape => shape !== null));

		for (const shape of human.shapes) {
			const { vertices } = shape.apply(human.m2);
			const moved = vertices.map((value, i) => Math.abs(value - human.m2.vertices[i]));
			const largest = moved.reduce((a, b) => Math.max(a, b));
			assert.ok(largest > 0.001 && largest < 0.05, String(largest));
			assert.ok(moved.every((distance, i) => distance < 0.001 || human.m2.vertices[i - i % 3 + 1] > head[1] - 0.1));
		}

		// orcs stand upright with another model, which has its own shapes
		const [hunched, upright] = [await get_shapes(2, 0), await get_shapes(2, 0, 1968587)];
		const get_files = ({ shapes }) => new Set(shapes.filter(shape => shape !== null).map(({ file_data_id }) => file_data_id));
		assert.ok(get_files(hunched).size > 10 && get_files(hunched).isDisjointFrom(get_files(upright)));
		assert.equal(get_files(hunched).size, get_files(upright).size);

		// the game has files of male nightborne for some of the females, which do not fit
		const nightborne = await get_shapes(27, 1);
		assert.ok(nightborne.shapes.includes(null) && get_files(nightborne).size > 0);
		assert.ok([...get_files(nightborne)].every(id => nightborne.skelLoader.boneFileIDs.includes(id)));
	});

	test('characters which the user has saved can be used', async t => {
		const { create_character } = require_source('api/characters');
		const { config } = core.view;
		const { characterExportPath: previous } = config;
		t.after(() => config.characterExportPath = previous);

		config.characterExportPath = path.join(directory, 'saved_characters');
		assert.deepEqual((await call('list_saved_characters', {})).characters, []);

		// this is how the Characters tab saves them.
		const { look } = await create_character({ race: 'Orc', sex: 'female', seed: 1, other_equipment: 'NONE' });
		const model_id = require_source('db/caches/DBCharacterCustomization').get_race_models(look.wearer.race_id).get(look.wearer.sex);
		const content = JSON.stringify({ version: 2, race_id: look.wearer.race_id, model_id, choices: look.customization_choices, equipment: { 16: 19019 }, geosets: [{ id: 1801, index: 0, checked: true }] });

		fs.mkdirSync(config.characterExportPath);
		for (const [name, data] of [['Garona-00001', content], ['Twin-00002', content], ['Twin-00003', content], ['Broken-00004', '{']])
			fs.writeFileSync(path.join(config.characterExportPath, name + '.json'), data);

		const { characters, total } = await call('list_saved_characters', {});
		assert.equal(total, 4);
		assert.deepEqual(characters.filter(({ error }) => !error), ['Garona', 'Twin-00002', 'Twin-00003'].map(saved_character => ({ saved_character, race: 'Orc', sex: 'female' })));

		const garona = await create_character({ saved_character: 'garona' });
		assert.deepEqual(garona.look.customization_choices, look.customization_choices);
		assert.deepEqual(garona.look.custom_geosets, [{ id: 1801, index: 0, checked: true }]);
		assert.deepEqual(garona.details.equipment.map(({ slot, item }) => [slot, item]), [['Main-hand', 19019]]);
		assert.deepEqual([garona.file, garona.details.seed], ['characters/Garona', undefined]);
		assert.equal((await create_character({ saved_character: 'Garona', empty_slots: ['Main-hand'] })).details.equipment.length, 0);

		await assert.rejects(create_character({ saved_character: 'Twin' }), { code: 'AMBIGUOUS' });
		assert.equal((await create_character({ saved_character: 'Twin-00003' })).file, 'characters/Twin-00003');
		await assert.rejects(create_character({ saved_character: 'Broken' }), { code: 'FAILED' });
		await assert.rejects(create_character({ saved_character: 'Nobody' }), { code: 'NOT_FOUND' });
		await assert.rejects(create_character({ saved_character: 'Garona', seed: 1 }), { code: 'INVALID' });
	});

	test('characters need the application, but only for some formats', async () => {
		const { results } = await call('export_characters', { characters: [{ race: 'Gnome', seed: 1 }], format: 'GLB' });
		assert.equal(results[0].error.code, 'GPU_REQUIRED');

		const report = await call('export_characters', { characters: [{ race: 'Gnome', seed: 1 }], format: 'RAW' });
		assert.deepEqual(get_missing_files(report), []);
		assert.deepEqual([report.results[0].race, report.results[0].seed], ['Gnome', 1]);
	});

	test('pictures need the application, and are for a few items', async () => {
		const pictures = { preview_models: { models: [{ model: MURLOC }] }, preview_creatures: { creatures: [MECHANOCAT] }, preview_characters: { characters: [{}] }, preview_textures: { textures: ['interface/icons/inv_sword_01.blp'] }, preview_sounds: { sounds: ['kit:2523'] } };

		for (const [name, params] of Object.entries(pictures)) {
			await assert.rejects(call(name, params), { code: 'GPU_REQUIRED' });

			const [[key, items]] = Object.entries(params);
			await assert.rejects(call(name, { [key]: Array(17).fill(items[0]) }), { code: 'INVALID' });
		}
	});

	test('only what is visible of a building decides how large it is in a picture', async () => {
		const core = require_source('core');
		const WMOLoader = require_source('3D/loaders/WMOLoader');
		const WMORendererGL = require_source('3D/renderers/WMORendererGL');

		const wmo = new WMOLoader(await core.view.casc.getFile(require_source('casc/listfile').getByFilename(OLD_FARM)), OLD_FARM, true);
		await wmo.load();

		const groups = await Promise.all(Array.from({ length: wmo.groupCount }, (_, index) => wmo.getGroup(index)));
		const renderer = Object.assign(Object.create(WMORendererGL.prototype), {
			wmo,
			groups: groups.map(({ renderBatches }, index) => ({ index, visible: true, draw_calls: renderBatches.map(batch => ({ start: batch.firstFace, count: batch.numFaces })) }))
		});

		// this one has a few points high above its roof, which nothing uses.
		const get_top = lists => lists.flat().reduce((top, value, i) => i % 3 === 1 ? Math.max(top, value) : top, -Infinity);
		const top = get_top(await renderer.getVisiblePositions());
		assert.ok(top > 10 && top < 20, String(top));
		assert.ok(get_top(groups.map(group => [...group.vertices])) > 40);
	});

	test('mounts and pets are found by name, and by where they come from', async () => {
		const find = async params => (await call('search_mounts_and_pets', { limit: 500, ...params })).mounts_and_pets;

		const [invincible] = await find({ query: 'invincible' });
		assert.deepEqual([invincible.creature, invincible.name, invincible.source], ['mount:363', 'Invincible', 'drop']);
		assert.ok(invincible.mount_types.includes('flying'));

		const citadel = await find({ query: 'icecrown citadel' });
		assert.ok(citadel.some(entry => entry.creature === invincible.creature) && citadel.some(entry => entry.kind === 'pet'));
		assert.ok(citadel.every(entry => entry.source_text.includes('Icecrown Citadel') && !entry.source_text.includes('|')));

		const [squirrel] = await find({ query: 'mechanical squirrel', pet_family: 'mechanical', source: 'profession' });
		assert.deepEqual([squirrel.name, squirrel.kind], ['Mechanical Squirrel', 'pet']);

		assert.ok((await find({ mount_type: 'aquatic' })).every(entry => entry.kind === 'mount' && entry.mount_types.includes('aquatic')));
		await assert.rejects(find({ kind: 'pet', mount_type: 'flying' }), { code: 'INVALID' });
	});

	test('mounts and pets which players never see are only listed if asked for', async () => {
		const get_total = async params => (await call('search_mounts_and_pets', { limit: 1, ...params })).total;

		for (const kind of ['mount', 'pet'])
			assert.ok(await get_total({ kind, include_hidden: true }) > await get_total({ kind }));

		assert.equal(await get_total({ query: '[PH]' }), 0);
		const { mounts_and_pets } = await call('search_mounts_and_pets', { query: '[PH]', include_hidden: true });
		assert.ok(mounts_and_pets.length > 0 && mounts_and_pets.every(entry => entry.is_hidden));
	});

	test('every mount and pet has a model', async () => {
		await call('search_creatures', { query: 'murloc' });
		const DBCreatures = require_source('db/caches/DBCreatures');
		const DBMountsAndPets = require_source('db/caches/DBMountsAndPets');
		await DBMountsAndPets.initialize_mounts_and_pets();

		const entries = [...DBMountsAndPets.get_all_mounts().values(), ...DBMountsAndPets.get_all_pets().values()];
		const missing = entries.filter(entry => !entry.is_hidden && !DBCreatures.getFileDataIDByDisplayID(entry.displayID));
		assert.ok(entries.length > 4000);
		assert.deepEqual(missing.map(entry => entry.name), []);
	});

	test('mounts and pets are exported with each of their looks', async () => {
		const { looks, skin, look_count } = await call('describe_creature', { creature: MECHANOCAT });
		const [first, second] = looks.items;
		assert.ok(looks.total === look_count && look_count > 1);
		assert.deepEqual([first.creature, first.skin], [MECHANOCAT, skin.name]);
		assert.notEqual(first.skin, second.skin);

		const references = [first.creature, second.creature, 'pet:39'];
		const report = await call('export_creatures', { creatures: references.map(creature => ({ creature })), format: 'GLB', folder: 'collection' });
		assert.equal(report.exported, 3);
		assert.deepEqual(get_missing_files(report), []);
		assert.deepEqual(report.results.map(result => result.creature), references);
		assert.deepEqual(report.results.slice(0, 2).map(result => result.skin), [first.skin, second.skin]);
		assert.ok(report.results[1].output.endsWith('_' + second.display_id + '.glb'));
		assert.deepEqual(report.results.map(result => path.basename(path.dirname(result.output))), ['mounts', 'mounts', 'pets']);
		assert.ok(report.results.every(({ output }) => read_glb(output).images.length > 0));

		await assert.rejects(call('describe_creature', { creature: MECHANOCAT + ':1' }), error => error.code === 'NOT_FOUND' && error.details.looks.items.includes(second.creature));
		await assert.rejects(call('describe_creature', { creature: 'mount:0' }), { code: 'NOT_FOUND' });
	});

	test('mounts with the same name do not replace each other', async () => {
		const { mounts_and_pets } = await call('search_mounts_and_pets', { query: 'winterspring frostsaber', kind: 'mount' });
		const creatures = mounts_and_pets.filter(entry => entry.name === mounts_and_pets[0].name).map(({ creature }) => ({ creature }));
		assert.ok(creatures.length > 1);

		const { results } = await call('export_creatures', { creatures, format: 'STL', folder: 'collection' });
		assert.ok(results.every(({ ok, creature, output }) => ok && output.endsWith('_' + creature.split(':')[1] + '.stl')));
	});

	test('water in the map viewer has the color of its zone', async () => {
		const provider = new (require_source('map-viewer/FogDataProvider'))(0);
		await provider.load();

		const colors = [[630, 170, -8830], [-3700, 60, -10350]].map(position => {
			provider.update(position);
			const { close_river_color, close_ocean_color } = provider.liquid_colors;
			return [...close_river_color, ...close_ocean_color];
		});

		// Stormwind and the Swamp of Sorrows
		assert.ok(colors.flat().every(value => value > 0 && value < 1), JSON.stringify(colors));
		assert.notDeepEqual(colors[0], colors[1]);
	});

	test('tables can be queried', async () => {
		assert.ok((await call('list_tables', { query: 'creature display' })).tables.includes('CreatureDisplayInfo'));

		const { columns } = await call('describe_table', { table: 'creaturedisplayinfo' });
		assert.equal(columns[0].name, 'ID');
		assert.equal(columns.find(column => column.name === 'ModelID').refers_to, 'CreatureModelData.ID');
		const textures = columns.find(column => column.name === 'TextureVariationFileDataID');
		assert.ok(textures.length > 1);
		assert.equal(textures.refers_to, 'file');

		// only to tables which exist.
		const { tables } = await call('list_tables', { limit: 2000 });
		assert.ok(columns.every(({ refers_to }) => refers_to === undefined || refers_to === 'file' || tables.includes(refers_to.split('.')[0])));

		const query = async params => (await call('query_table', { table: 'Map', columns: ['ID', 'Directory'], ...params }));
		assert.deepEqual((await query({ where: [{ column: 'directory', value: 'KALIMDOR' }] })).rows, [{ ID: 1, Directory: 'Kalimdor' }]);
		assert.deepEqual((await query({ where: [{ column: 'ID', op: 'in', value: [1, '0'] }], order_by: 'ID', is_descending: true })).rows.map(row => row.ID), [1, 0]);

		const all = await query({ limit: 1 });
		const low = await query({ where: [{ column: 'ID', op: '<', value: 100 }] });
		const high = await query({ where: [{ column: 'ID', op: '>=', value: 100 }] });
		assert.equal(all.rows.length, 1);
		assert.equal(low.total + high.total, all.total);

		await assert.rejects(query({ columns: ['Nothing'] }), { code: 'INVALID' });
		await assert.rejects(query({ where: [{ column: 'ID', value: 'text' }] }), { code: 'INVALID' });
		await assert.rejects(query({ where: [{ column: 'ID', op: 'in', value: 1 }] }), { code: 'INVALID' });
		await assert.rejects(call('query_table', { table: 'Mapp' }), error => error.code === 'NOT_FOUND' && error.details.suggestions[0] === 'Map');
	});

	test('columns with several values and floats can be compared', async () => {
		const where = [{ column: 'CreatureModelScale', value: 0.3 }, { column: 'TextureVariationFileDataID', op: '!=', value: 0 }];
		const query = conditions => call('query_table', { table: 'CreatureDisplayInfo', columns: ['CreatureModelScale', 'TextureVariationFileDataID'], where: conditions, limit: 1000 });

		const { rows } = await query([where[0]]);
		assert.ok(rows.length > 0 && rows.every(row => row.CreatureModelScale === 0.3));
		assert.ok((await query(where)).rows.every(row => !row.TextureVariationFileDataID.includes(0)));

		const texture = rows.find(row => row.TextureVariationFileDataID[0] > 0).TextureVariationFileDataID[0];
		assert.ok((await query([{ column: 'TextureVariationFileDataID', op: 'contains', value: texture }])).rows.every(row => row.TextureVariationFileDataID.includes(texture)));
	});

	test('tables are exported completely or in part', async () => {
		const { rows } = await call('describe_table', { table: 'Map' });
		const csv = await call('export_table', { table: 'map', format: 'CSV' });
		assert.equal(csv.rows, rows);
		assert.equal(path.basename(csv.output), 'Map.csv');
		assert.match(fs.readFileSync(csv.output, 'utf8'), /^ID[;,]/);

		const sql = await call('export_table', { table: 'Map', format: 'SQL', columns: ['Directory', 'ID'], where: [{ column: 'ID', value: 1 }], create_table: false });
		assert.equal(sql.rows, 1);
		assert.match(fs.readFileSync(sql.output, 'utf8'), /'Kalimdor'/);
		assert.doesNotMatch(fs.readFileSync(sql.output, 'utf8'), /CREATE TABLE/);

		const db2 = await call('export_table', { table: 'Map', format: 'DB2' });
		assert.match(fs.readFileSync(db2.output).toString('latin1', 0, 4), /^WDC/);

		await assert.rejects(call('export_table', { table: 'Map', format: 'CSV', where: [{ column: 'ID', value: -1 }] }), { code: 'NOT_FOUND' });
		await assert.rejects(call('export_table', { table: 'Map', format: 'DB2', columns: ['ID'] }), { code: 'INVALID' });
	});
});
