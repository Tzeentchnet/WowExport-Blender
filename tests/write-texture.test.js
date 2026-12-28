/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { require_source, start } = require('./headless');

let core;
let directory;
let loaded;

before(() => {
	directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wow_export_test_'));
	core = start(directory);

	const BufferWrapper = require_source('buffer');
	core.view.casc = {
		getFile: async id => {
			loaded.push(id);
			if (id === 404)
				throw new Error('missing');

			return new BufferWrapper(Buffer.from('texture ' + id));
		}
	};
});

after(() => fs.rmSync(directory, { recursive: true, force: true }));

const get_file = name => path.join(directory, name);

test('textures are written once for each export', async () => {
	const { write_texture } = require_source('3D/exporters/write-texture');
	const recorder = require_source('export-recorder');
	const file = get_file('a.blp');
	loaded = [];

	const helper = {};
	const write = (id, name, export_helper = helper) => write_texture(export_helper, id, get_file(name), { raw: true });

	const first = await recorder.record(async record => {
		assert.equal(await write(1, 'a.blp'), true);
		return record;
	});

	// something else in the same export still has it as one of its files.
	const second = await recorder.record(async record => {
		assert.equal(await write(1, 'a.blp'), false);
		return record;
	});

	assert.deepEqual([[...first.files], [...second.files]], [[file], [file]]);
	assert.deepEqual(loaded, [1]);

	// models which are not in the same folder can each have their own.
	assert.equal(await write(1, 'other/a.blp'), true);
	assert.equal(await write(2, 'a.blp'), true);
	assert.equal(fs.readFileSync(file, 'utf8'), 'texture 2');

	// may have been deleted since.
	fs.rmSync(file);
	assert.equal(await write(1, 'a.blp', {}), true);
	assert.equal(fs.readFileSync(file, 'utf8'), 'texture 1');
});

test('textures which fail are tried again', async () => {
	const { write_texture } = require_source('3D/exporters/write-texture');
	const helper = {};
	loaded = [];

	for (let i = 0; i < 2; i++)
		await assert.rejects(write_texture(helper, 404, get_file('missing.blp'), { raw: true }), /missing/);

	assert.deepEqual(loaded, [404, 404]);
});

test('textures which may not be needed are only written later, but have to be readable', async () => {
	const { prepare_texture } = require_source('3D/exporters/write-texture');
	const { getFile } = core.view.casc;
	const file = get_file('later.blp');

	// only as much of a texture as it takes to recognize it.
	const header = Buffer.alloc(1172);
	header.writeUInt32LE(0x32504C42, 0);
	header.writeUInt32LE(1, 4);
	header.writeUInt8(1, 8);
	core.view.casc.getFile = async id => id === 404 ? getFile(id) : new (require_source('buffer'))(header);

	try {
		loaded = [];
		await assert.rejects(prepare_texture({}, 404, file, { raw: true }), /missing/);

		const write = await prepare_texture({}, 1, file, { raw: true });
		assert.ok(!fs.existsSync(file));

		assert.equal(await write(), true);
		assert.deepEqual(fs.readFileSync(file), header);
	} finally {
		core.view.casc.getFile = getFile;
	}
});

test('textures are staged again once Blender does not have them anymore', async () => {
	const { write_texture } = require_source('3D/exporters/write-texture');
	const staging = require_source('staging');
	const helper = {};
	const files = new Set();
	const received = [];
	loaded = [];

	staging.set_area({ directory: get_file('staging'), files, receive: async file => received.push(path.basename(file)) });

	try {
		const write = () => write_texture(helper, 1, get_file('staging/a.blp'), { raw: true });
		assert.deepEqual([await write(), await write()], [true, false]);

		files.clear();
		assert.deepEqual([await write(), await write()], [true, false]);
	} finally {
		staging.set_area(null);
	}

	assert.deepEqual(received, ['a.blp', 'a.blp']);
	assert.ok(!fs.existsSync(get_file('staging')));
});
