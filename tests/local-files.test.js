/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { require_source, start } = require('./headless');

// data archives have this in front of each file.
const ENTRY_HEADER_SIZE = 0x1E;

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wow_export_local_'));
const storage = path.join(directory, 'Data', 'data');

let core;
let BufferWrapper;
let CASCLocal;

before(() => {
	core = start(directory);
	BufferWrapper = require_source('buffer');
	CASCLocal = require_source('casc/casc-source-local');
	fs.mkdirSync(storage, { recursive: true });
});

after(() => fs.rmSync(directory, { recursive: true, force: true }));

const md5 = data => crypto.createHash('md5').update(data).digest();

/** Pack data like the game does, with every other block being compressed. */
const pack = (...texts) => {
	const blocks = texts.map((text, i) => i % 2 === 0 ? Buffer.from('N' + text) : Buffer.concat([Buffer.from('Z'), zlib.deflateSync(text)]));
	const header = Buffer.alloc(12 + blocks.length * 24);
	header.write('BLTE');
	header.writeUInt32BE(header.length, 4);
	header.writeUInt32BE(blocks.length | 0x0F000000, 8);

	blocks.forEach((block, i) => {
		header.writeUInt32BE(block.length, 12 + i * 24);
		header.writeUInt32BE(texts[i].length, 16 + i * 24);
		md5(block).copy(header, 20 + i * 24);
	});

	return { key: md5(header).toString('hex'), data: Buffer.concat([header, ...blocks]) };
};

/** Create a local installation with a single file, and count how often it is downloaded. */
const create_source = (key, local, remote) => {
	fs.writeFileSync(path.join(storage, 'data.000'), Buffer.concat([Buffer.alloc(ENTRY_HEADER_SIZE), local]));

	const source = new CASCLocal(directory);
	source.downloads = 0;
	source.localIndexes.set(key.substring(0, 18), { index: 0, offset: 0, size: ENTRY_HEADER_SIZE + local.length });
	source.cache = { getFile: async () => null, storeFile: async () => {} };
	source.remote = { archives: new Map(), formatCDNKey: key => key, getDataFile: async () => {
		source.downloads++;
		return new BufferWrapper(remote);
	} };

	source.rootTypes = [{ localeFlags: 0x2, contentFlags: 0 }];
	source.rootEntries.set(1, new Map([[0, 'content']]));
	source.encodingKeys.set('content', key);
	return source;
};

const read = async source => (await source.getFile(1)).readString();

test('damaged files of a local installation are downloaded', async () => {
	const { key, data } = pack('first ', 'second ', 'third');
	const intact = create_source(key, data, data);
	assert.deepEqual([await read(intact), intact.downloads], ['first second third', 0]);

	// in the header, in a block that is only read later, and if the end is missing.
	const damage = (offset) => {
		const damaged = Buffer.from(data);
		damaged[offset] ^= 1;
		return damaged;
	};

	for (const local of [damage(20), damage(data.length - 1), data.subarray(0, data.length - 2), Buffer.alloc(data.length)]) {
		const source = create_source(key, local, data);
		assert.deepEqual([await read(source), source.downloads], ['first second third', 1]);
	}

	// nothing else can be done if this is damaged as well.
	await assert.rejects(async () => read(create_source(key, damage(data.length - 1), damage(data.length - 1))), /Invalid block data hash/);
});

test('files which macOS adds are not read as data of the game', async () => {
	const index = Buffer.alloc(0x20 + 8 + 18);
	index.writeInt32LE(0x10);
	index.writeInt32LE(18, 0x20);
	index.write('0123456789abcdef01', 0x28, 'hex');

	const apple_double = Buffer.alloc(64);
	apple_double.writeUInt32BE(0x00051607);

	fs.writeFileSync(path.join(storage, '0000000001.idx'), index);
	fs.writeFileSync(path.join(storage, '._0000000001.idx'), apple_double);

	const source = new CASCLocal(directory);
	await source.loadIndexes();
	assert.deepEqual([...source.localIndexes.keys()], ['0123456789abcdef01']);

	const legacy = path.join(directory, 'legacy');
	fs.mkdirSync(legacy);
	for (const name of ['common.MPQ', '._common.MPQ', 'readme.txt'])
		fs.writeFileSync(path.join(legacy, name), '');

	const { MPQInstall } = require_source('mpq/mpq-install');
	assert.deepEqual(await new MPQInstall(legacy)._scan_mpq_files(legacy), [path.join(legacy, 'common.MPQ')]);
});

test('files without a version for the own language use another one', async () => {
	const LOW_VIOLENCE = 0x80;
	const source = new CASCLocal(directory);
	source.locale = 0x2;
	source.rootTypes = [
		{ localeFlags: 0x40, contentFlags: 0 },
		{ localeFlags: 0x2, contentFlags: LOW_VIOLENCE },
		{ localeFlags: 0x40, contentFlags: LOW_VIOLENCE },
		{ localeFlags: 0x2, contentFlags: 0 },
		{ localeFlags: 0x2 | 0x40, contentFlags: 0 }
	];

	const versions = [[0, 1, 2, 3, 4], [0, 1, 2], [2, 0], [2]];
	versions.forEach((types, id) => source.rootEntries.set(id, new Map(types.map(type => [type, 'content_' + type]))));
	for (let type = 0; type < source.rootTypes.length; type++)
		source.encodingKeys.set('content_' + type, type);

	assert.deepEqual(versions.map((_, id) => source._getEncodingKey(id)), [3, 1, 0, 2]);
	assert.deepEqual([source.fileExists(3), source.fileExists(4), source.getValidRootEntries()], [true, false, [0, 1, 2, 3]]);
	assert.throws(() => source._getEncodingKey(4), /does not exist/);
});

test('lists of files are in the chosen order', () => {
	const { formatEntries } = require_source('casc/listfile');
	const names = new Map([[30, 'a.blp'], [4, 'c.blp'], [100, 'b.blp']]);
	const get_list = () => formatEntries([...names.keys()], id => names.get(id));

	assert.deepEqual(get_list(), ['a.blp [30]', 'b.blp [100]', 'c.blp [4]']);

	core.view.config.listfileSortByID = true;
	assert.deepEqual(get_list(), ['c.blp [4]', 'a.blp [30]', 'b.blp [100]']);
	core.view.config.listfileSortByID = false;
});
