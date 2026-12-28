/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const { after, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { require_source, start } = require('./headless');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wow_export_map_scene_'));
after(() => fs.rmSync(directory, { recursive: true, force: true }));

const core = start(directory);
const BufferWrapper = require_source('buffer');
const recorder = require_source('export-recorder');
const staging = require_source('staging');
const GLTFWriter = require_source('3D/writers/GLTFWriter');
const { GLBSceneWriter, read_model } = require_source('3D/writers/GLBSceneWriter');

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const OTHER_PIXEL = Buffer.concat([PIXEL, Buffer.from([0])]);

const read_glb = file => {
	const data = fs.readFileSync(file);
	assert.equal(data.readUInt32LE(8), data.length);
	return JSON.parse(data.toString('utf8', 20, 20 + data.readUInt32LE(12)));
};

const assert_close = (actual, expected, tolerance = 1e-5) => {
	assert.equal(actual.length, expected.length);
	assert.ok(actual.every((value, i) => Math.abs(value - expected[i]) <= tolerance), actual + ' is not ' + expected);
};

/**
 * Write a model to a .glb file in memory, the way that maps have them.
 * @param {string} name
 * @param {Buffer} image
 * @param {Array<{ triangles: number[], surface?: object }>} meshes
 * @returns {Promise<Buffer>}
 */
const write_model = async (name, image, meshes) => {
	const files = new Map();
	staging.set_area({ directory, files: new Set(), receive: async (file, data) => files.set(file, data) });

	try {
		const writer = new GLTFWriter(path.join(directory, name), name);
		writer.setVerticesArray([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 5]);
		writer.setNormalArray(Array(4).fill([0, 0, 1]).flat());
		writer.addUVArray([0, 0, 1, 0, 0, 1, 1, 1]);
		writer.setTextureMap(new Map([[1, { matName: name + '.png', matPathRelative: name + '.png' }]]));
		writer.setTextureBuffers(new Map([[1, new BufferWrapper(image)]]));

		// only the second of these shaders uses the alpha channel of the texture.
		for (const [i, { triangles, surface }] of meshes.entries())
			writer.addMesh('Geoset' + i, triangles, name + '.png', { blend: 0, flags: 0, shader: surface ? 0x10 : 0, textureCount: 1, images: [0] }, surface);

		await core.with_config({ exportSimpleMaterials: true, modelsExportAnimations: false }, () => writer.write(true, 'glb'));
		return files.get(path.join(directory, name + '.glb'));
	} finally {
		staging.set_area(null);
	}
};

test('tilted buildings take the space that the game has for them', () => {
	const { get_placement, get_placement_matrix, mat4_from_quat_trs } = require_source('3D/Transforms');

	// two bridges and a tower, with the bounds from their own files and those from the files of map tiles.
	const buildings = [
		{ box: [[-71.3477, -107.8577, -25.6549], [45.1630, 107.8576, 34.1682]], position: [15587.4053, 17.8273, 26724.7344], rotation: [15.5, 307, 14.5], lower: [15483.3604, -44.1996, 26594.1074], upper: [15708.5596, 94.7941, 26839.7988] },
		{ box: [[-17.7982, -19.0124, -20.1745], [17.9312, 19.0124, 46.1652]], position: [20092.3477, 1573.78, 11885.8965], rotation: [22.8038, 346.8870, -13.4995], lower: [20067.3418, 1544.6553, 11858.9248], upper: [20121.0137, 1626.1505, 11923.9033] },
		{ box: [[-13.1079, -7.9455, -0.3574], [9.4965, 7.8983, 7.1363]], position: [21069.2168, -59.9179, 22639.4453], rotation: [-18.0884, 51.5, -24.2041], lower: [21054.1504, -67.3757, 22623.1309], upper: [21081.7930, -47.6855, 22650.2832] }
	];

	for (const { box, position, rotation, lower, upper } of buildings) {
		const matrix = get_placement_matrix(position, rotation, 1024);
		const corners = Array.from({ length: 8 }, (_, i) => {
			const [x, y, z] = [0, 1, 2].map(axis => box[i >> axis & 1][axis]);
			return [0, 1, 2].map(axis => matrix[axis] * x + matrix[axis + 4] * z - matrix[axis + 8] * y + matrix[axis + 12]);
		});

		const get_limits = pick => [0, 1, 2].map(axis => pick(...corners.map(corner => corner[axis])));
		const from_corner = ([x, y, z]) => [17066.666 - x, y, 17066.666 - z];
		const [low, high] = [from_corner(upper), from_corner(lower)];
		assert_close(get_limits(Math.min), [low[0], lower[1], low[2]], 0.02);
		assert_close(get_limits(Math.max), [high[0], upper[1], high[2]], 0.02);

		const placement = get_placement(position, rotation, 2048);
		const placed = new Float32Array(16);
		mat4_from_quat_trs(placed, placement.translation, placement.rotation, Array(3).fill(placement.scale));
		assert_close(placed, get_placement_matrix(position, rotation, 2048));
	}
});

test('objects with the same model share its mesh, and models share their materials and textures', async () => {
	const leaves = { alphaMode: 'MASK', alphaCutoff: 0.5 };
	const tree = read_model(await write_model('tree', PIXEL, [{ triangles: [0, 1, 2] }, { triangles: [2, 1, 0], surface: leaves }, { triangles: [1, 2, 0] }]), 'tree');
	const bush = read_model(await write_model('bush', PIXEL, [{ triangles: [0, 1, 2], surface: leaves }]), 'tree');
	const rock = read_model(await write_model('tree', OTHER_PIXEL, [{ triangles: [0, 1, 2] }]), 'rock');

	// surfaces with the same material are joined, and vertices which nothing uses are left out.
	assert.deepEqual(tree.parts.map(({ indices }) => indices.length), [6, 3]);
	assert.equal(tree.positions.length, 9);

	const file = path.join(directory, 'scene.glb');
	const record = await recorder.record(async record => {
		const writer = new GLBSceneWriter('scene', { wow_units: 'metres' });
		const [tree_mesh, bush_mesh, rock_mesh] = [tree, bush, rock].map(model => writer.add_mesh(model));

		const group = writer.add_node({ name: 'Doodads', translation: [10, 0, 0] });
		writer.add_node({ name: 'tree', mesh: tree_mesh, parent: group, translation: [0, 5, 0], scale: 2 });

		// a quarter turn around the vertical axis, with something that turns along with it.
		const turned = writer.add_node({ name: 'tree', mesh: tree_mesh, parent: group, rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2], extras: { wow_file_data_id: 5 } });
		writer.add_node({ name: 'bush', mesh: bush_mesh, parent: turned, translation: [20, 0, 0] });
		writer.add_node({ name: 'rock', mesh: rock_mesh });
		await writer.write(file);
		return record;
	});

	const root = read_glb(file);
	assert.deepEqual(root.meshes.map(mesh => [mesh.name, mesh.primitives.map(({ material }) => material)]), [['tree', [0, 1]], ['tree_2', [1]], ['rock', [2]]]);
	assert.deepEqual(root.materials.map(({ name, alphaMode, pbrMetallicRoughness }) => [name, alphaMode, pbrMetallicRoughness.baseColorTexture.index]), [['tree', undefined, 0], ['tree_mask', 'MASK', 0], ['tree_2', undefined, 1]]);
	assert.deepEqual(root.images.map(({ name, mimeType }) => [name, mimeType]), [['tree', 'image/png'], ['tree_2', 'image/png']]);
	assert.deepEqual(root.nodes.map(({ name, mesh, children }) => [name, mesh, children]), [
		['scene', undefined, [1, 5]], ['Doodads', undefined, [2, 3]], ['tree', 0, undefined], ['tree', 0, [4]], ['bush', 1, undefined], ['rock', 2, undefined]
	]);
	assert.deepEqual([root.nodes[0].extras, root.nodes[3].extras], [{ wow_units: 'metres' }, { wow_file_data_id: 5 }]);

	// numbers start at multiples of their size, and the images are complete.
	assert.ok(root.bufferViews.every(view => view.byteOffset % 4 === 0));
	const data = fs.readFileSync(file);
	const images = root.images.map(({ bufferView }) => root.bufferViews[bufferView]).map(({ byteOffset, byteLength }) => {
		const first = 28 + data.readUInt32LE(12) + byteOffset;
		return data.subarray(first, first + byteLength);
	});
	assert.deepEqual(images, [PIXEL, OTHER_PIXEL]);

	// each object counts, and bounds are like in Blender, where Z points up.
	const { triangles, objects, materials, bounds } = record.contents.get(file);
	assert.deepEqual([triangles, objects, materials], [3 + 3 + 1 + 1, 4, 3]);
	assert_close(bounds.min, [0, 0, 0]);
	assert_close(bounds.max, [12, 21, 7]);
	assert.deepEqual([[...record.see_through.blended], [...record.see_through.cut_out]], [[], ['tree_mask']]);
});

test('models without any surfaces have no mesh', async () => {
	assert.equal(read_model(await write_model('glow', PIXEL, []), 'glow'), null);
});

test('liquids only have the squares which are visible, and face up', () => {
	const { get_tile_liquids, get_building_liquid } = require_source('3D/LiquidGeometry');
	const SIZE = 1600 / 3 / 16 / 8;

	const get_normal = ({ positions, indices }, triangle) => {
		const [a, b, c] = indices.slice(triangle * 3, triangle * 3 + 3).map(index => positions.slice(index * 3, index * 3 + 3));
		const [u, v] = [b, c].map(corner => corner.map((value, i) => value - a[i]));
		return Math.sign(u[2] * v[0] - u[0] * v[2]);
	};

	const chunks = [{ position: [100, 200, 7] }, { position: [100 - SIZE * 8, 200, 7] }];
	const get_instance = (liquidType, bitmap) => ({ liquidType, width: 2, height: 1, xOffset: 1, yOffset: 3, vertexData: { height: [1, 2, 3, 4, 5, 6] }, bitmap });
	const surfaces = get_tile_liquids(chunks, [
		{ instances: [get_instance(5), get_instance(9, [0b10]), undefined, { ...get_instance(7), vertexData: {} }] },
		{ instances: [get_instance(5, [0b01])] }
	]);

	assert.deepEqual(surfaces.map(({ type, indices }) => [type, indices.length / 6]), [[5, 3], [9, 1]]);
	assert_close(surfaces[0].positions.slice(0, 6), [200 - SIZE, 1, 100 - SIZE * 3, 200 - SIZE * 2, 2, 100 - SIZE * 3]);
	assert.ok(surfaces.every(surface => surface.indices.every((_, i) => i % 3 > 0 || get_normal(surface, i / 3) === 1)));
	assert.deepEqual(new Set(surfaces[1].indices), new Set([1, 2, 4, 5]));
	assert.deepEqual(get_tile_liquids(chunks, [undefined, {}]), []);

	const pool = get_building_liquid({ corner: [10, 20, 0], vertX: 3, vertY: 2, tileX: 2, tileY: 1, vertices: [1, 1, 1, 1, 1, 2].map(height => ({ height })), tiles: [0x0F, 0x01] });
	assert.deepEqual(pool.indices.length, 6);
	assert_close(pool.positions.slice(-3), [10 + SIZE * 2, 2, -20 - SIZE]);
	assert.deepEqual([get_normal(pool, 0), get_normal(pool, 1)], [1, 1]);
});

test('textures of a map are only converted once, and never to what only Blender can read', async () => {
	const { get_texture } = require_source('3D/exporters/write-texture');
	const MapSceneExporter = require_source('3D/exporters/MapSceneExporter');
	const loaded = [];

	// an image with four pixels which is not compressed, and one that is.
	const create_texture = (encoding, data) => {
		const file = Buffer.alloc(1172 + data.length);
		file.write('BLP2', 0, 'latin1');
		file.writeUInt32LE(1, 4);
		file.set([encoding, 0, 0, 0], 8);
		file.writeUInt32LE(4, 12);
		file.writeUInt32LE(4, 16);
		file.writeUInt32LE(1172, 20);
		file.writeUInt32LE(data.length, 84);
		file.set(data, 1172);
		return file;
	};

	core.view.casc = { getFile: async id => loaded.push(id) && new BufferWrapper(create_texture(2, Buffer.alloc(8, id))) };

	const exporter = new MapSceneExporter();
	const get_types = async () => {
		const textures = [];
		for (const [id, mask] of [[3, 0b1111], [3, 0b0111], [3, 0b1111], [4, 0b1111]])
			textures.push(await get_texture(id, mask));

		return textures.map(texture => texture.raw.toString('latin1', 0, 4).replace(/[^A-Z ]/g, ''));
	};

	staging.set_area({ directory, files: new Set(), receive: async () => {}, keep_texture: (key, convert) => exporter._keep_texture(key, convert) });
	assert.deepEqual(await get_types(), Array(4).fill('PNG'));
	assert.deepEqual(loaded, [3, 3, 4]);

	// what is sent to Blender does not have to be converted.
	staging.set_area({ directory, files: new Set(), receive: async () => {}, reads_dds: true });
	assert.deepEqual(await get_types(), ['DDS ', 'PNG', 'DDS ', 'DDS ']);
	staging.set_area(null);
});
