/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { require_source } = require('./headless');

const ADTLoader = require_source('3D/loaders/ADTLoader');
const BufferWrapper = require_source('buffer');
const FogDataProvider = require_source('map-viewer/FogDataProvider');
const { get_baked_light, get_blend_colors, get_light_colors } = require_source('3D/WMOVertexColors');
const { get_chosen_doodads } = require_source('3D/DoodadSets');

const get_chunk = (id, data) => {
	const header = Buffer.alloc(8);
	header.write([...id].reverse().join(''), 'latin1');
	header.writeUInt32LE(data.byteLength, 4);
	return Buffer.concat([header, Buffer.from(data.buffer)]);
};

test('buildings on map tiles only have their own doodad sets', () => {
	const adt = new ADTLoader(new BufferWrapper(Buffer.concat([
		get_chunk('MWDS', Uint16Array.of(7, 12, 1, 2, 3)),
		get_chunk('MWDR', Uint32Array.of(0, 1, 2, 2, 3, 4))
	])));
	adt.loadObj();

	assert.deepEqual([0, 1, 2].map(doodadSet => adt.getDoodadSets({ flags: 0x80, doodadSet })), [[7, 12], [1], [2, 3]]);
	assert.deepEqual(adt.getDoodadSets({ flags: 0, doodadSet: 2 }), [2]);
	assert.deepEqual(adt.getDoodadSets({ flags: 0x80, doodadSet: 3 }), [0]);
});

test('doodads of buildings are only used once if several sets have them', () => {
	const get_doodad = (offset, x, scale = 1) => ({ offset, position: [x, 0, 0], rotation: [0, 0, 0, 1], scale });
	const chair = get_doodad(0, 1), table = get_doodad(1, 1), large_chair = get_doodad(0, 1, 2), other_chair = get_doodad(0, 5);

	// the last one is the same file as the first, which is in the list twice.
	const wmo = {
		doodadSets: [{ firstInstanceIndex: 0, doodadCount: 2 }, { firstInstanceIndex: 2, doodadCount: 5 }, { firstInstanceIndex: 7, doodadCount: 0 }],
		doodads: [chair, table, { ...chair }, large_chair, { ...table }, other_chair, get_doodad(2, 1)],
		fileDataIDs: [10, 20, 10]
	};

	const get_result = (...indices) => get_chosen_doodads(wmo, Object.fromEntries(indices.map(index => [index, { checked: true }]))).map(({ set, doodads }) => [wmo.doodadSets.indexOf(set), doodads]);
	assert.deepEqual(get_result(0, 1, 2), [[0, [chair, table]], [1, [large_chair, other_chair]], [2, []]]);
	assert.deepEqual(get_result(1), [[1, [chair, large_chair, table, other_chair]]]);
	assert.deepEqual(get_chosen_doodads(wmo), []);
	assert.deepEqual(get_chosen_doodads({}, { 0: { checked: true } }), []);
});

test('normals of terrain have the same axes as its vertices', () => {
	// north, west and up
	const normals = Uint8Array.from({ length: 145 * 3 }, (_, i) => [10, 256 - 20, 100][i % 3]);
	const adt = new ADTLoader(new BufferWrapper(get_chunk('MCNK', Uint8Array.from(Buffer.concat([Buffer.alloc(128), get_chunk('MCNR', normals)])))));
	adt.loadRoot();

	assert.equal(adt.chunks[0].normals.length, 145);
	assert.deepEqual(adt.chunks[0].normals[144], [-20, 100, 10]);
});

test('all ways to store the masks of ground textures have the same result', () => {
	const expected = Uint8Array.from({ length: 64 * 64 }, (_, i) => i < 2000 ? 17 * (i % 16) : 34);
	const get_masks = (flags, layer_flags, masks) => {
		const header = Buffer.alloc(16);
		const adt = new ADTLoader(new BufferWrapper(Buffer.concat([
			get_chunk('MCNK', Uint8Array.from(Buffer.concat([
				get_chunk('MCLY', Uint32Array.of(0, 0, 0, 0, ...masks.flatMap((mask, i) => [i + 1, layer_flags, masks.slice(0, i).reduce((sum, e) => sum + e.length, 0), 0]))),
				get_chunk('MCAL', Uint8Array.from(masks.flat()))
			])))
		])));

		adt.loadTex({ flags });
		return adt.texChunks[0].alphaLayers;
	};

	// runs of up to 127 bytes, either as they are or with a single value. the last one is too long.
	const compressed = [];
	for (let i = 0; i < 2000; i += 100)
		compressed.push(100, ...expected.subarray(i, i + 100));
	for (let i = 2000; i < 4096; i += 127)
		compressed.push(0x80 | 127, 34);

	const nibbles = Array.from({ length: 2048 }, (_, i) => expected[i * 2] / 17 | (expected[i * 2 + 1] / 17) << 4);
	for (const [flags, layer_flags, mask] of [[0x4, 0x300, compressed], [0x4, 0x100, [...expected]], [0, 0x100, nibbles]]) {
		const masks = get_masks(flags, layer_flags, [mask, mask]);
		assert.equal(masks.length, 3);
		assert.ok(masks[0].every(value => value === 255));
		assert.deepEqual([...masks[1]], [...expected]);
		assert.deepEqual([...masks[2]], [...expected]);
	}
});

test('vertex colors of buildings are light, unless only the set for materials exists', () => {
	const first = [0, 0, 0, 0];
	const second = [0, 0, 0, 100];
	assert.equal(get_blend_colors({ flags: 0x1000004, vertexColours: [first, second] }), second);
	assert.equal(get_blend_colors({ flags: 0x1000000, vertexColours: [second] }), second);
	assert.equal(get_blend_colors({ flags: 0x4, vertexColours: [first] }), undefined);

	assert.equal(get_light_colors({ flags: 0x1000004, vertexColours: [first, second] }), first);
	assert.equal(get_light_colors({ flags: 0x1000000, vertexColours: [second] }), undefined);
	assert.equal(get_light_colors({ flags: 0 }), undefined);

	assert.equal(get_baked_light({ flags: 0x8, ambientColor: 0 }, { flags: 0x1000008, vertices: [0, 0, 0], vertexColours: [second] }), null);
});

test('light of the map viewer comes from every direction, even with a single ambient color', () => {
	const get_ambient = (row) => {
		const provider = new FogDataProvider(0);
		provider._light_data_table = { getRelationRows: () => [{ Time: 0, AmbientColor: 0xFF0000, ...row }] };
		const { ambient, horizon_ambient, ground_ambient } = provider._calc_fog_for_param(1, 1440).light_colors;
		return [ambient, horizon_ambient, ground_ambient];
	};

	assert.deepEqual(get_ambient({ HorizonAmbientColor: 0, GroundAmbientColor: 0 }), [[1, 0, 0], [1, 0, 0], [1, 0, 0]]);
	assert.deepEqual(get_ambient({ HorizonAmbientColor: 0x00FF00, GroundAmbientColor: 0 }), [[1, 0, 0], [0, 1, 0], [1, 0, 0]]);
});

test('light of buildings is what the game adds up', () => {
	const get_light = (wmo, group) => Array.from(get_baked_light(wmo, { vertices: [0, 0, 0], numBatchesA: 0, ...group }) ?? [], value => Math.round(value * 255));
	const vertexColours = [[10, 20, 100, 64]];

	// blue, green and red are twice as bright with this flag, and only rooms have the ambient light
	assert.deepEqual(get_light({ flags: 0x8, ambientColor: 0xFF030201 }, { flags: 0x2004, vertexColours }), [203, 42, 21]);
	assert.deepEqual(get_light({ flags: 0x8, ambientColor: 0xFF030201 }, { flags: 0xC, vertexColours }), [200, 40, 20]);

	// older ones store it on top of the ambient light, and multiply it with alpha
	assert.deepEqual(get_light({ flags: 0, ambientColor: 0xFF030201 }, { flags: 0x2004, vertexColours }), [200, 40, 20]);
	assert.deepEqual(get_light({ flags: 0, ambientColor: 0xFF323232 }, { flags: 0x2004, vertexColours }), [200, 50, 50]);

	// surfaces between rooms and the outside, where alpha is how much they belong to the outside
	const transition = { numBatchesA: 1, renderBatches: [{ lastVertex: 0 }], vertexColours: [[0, 0, 0, 51]] };
	assert.deepEqual(get_light({ flags: 0x8, ambientColor: 0xFF646464 }, { flags: 0x2004, ...transition }), [80, 80, 80]);

	// rooms without vertex colors, and the ambient light of groups or newer buildings
	assert.deepEqual(get_light({ flags: 0x8, ambientColor: 0xFF646464 }, { flags: 0x2000 }), [100, 100, 100]);
	assert.deepEqual(get_light({ flags: 0x8, ambientColor: 0, globalAmbientColors: [0xFF100000, 0xFF200000] }, { flags: 0x2000 }), [24, 0, 0]);
	assert.deepEqual(get_light({ flags: 0x8, ambientColor: 0 }, { flags: 0x2000, ambientColor: 0xFF000040 }), [0, 0, 64]);
	assert.deepEqual(get_light({ flags: 0x8, ambientColor: 0 }, { flags: 0x2000, ambientColor: 0xFFFFFFFF }), []);
});
