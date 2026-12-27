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

before(() => {
	directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wow_export_test_'));
	core = start(directory);
});

after(() => fs.rmSync(directory, { recursive: true, force: true }));

test('files are complete once their writer is closed', async () => {
	const FileWriter = require_source('file-writer');
	const recorder = require_source('export-recorder');
	const file = path.join(directory, 'lines.txt');
	const line = 'x'.repeat(1000);

	const record = await recorder.record(async record => {
		const writer = new FileWriter(file);
		for (let i = 0; i < 1000; i++)
			await writer.writeLine(line);

		await writer.close();
		assert.equal(fs.statSync(file).size, 1000 * (line.length + 1));

		recorder.warn('%d problems', 2);
		return record;
	});

	assert.deepEqual([...record.files], [file]);
	assert.deepEqual(record.warnings, ['2 problems']);
});

test('files which cannot be written are an error', async () => {
	const FileWriter = require_source('file-writer');
	const recorder = require_source('export-recorder');

	await recorder.record(async record => {
		// there is a directory in place of the file.
		const writer = new FileWriter(directory);
		await assert.rejects(async () => {
			await writer.writeLine('test');
			await writer.close();
		});

		assert.equal(record.files.size, 0);
	});
});

test('only one export is recorded at a time', async () => {
	const recorder = require_source('export-recorder');

	await recorder.record(async () => {
		await assert.rejects(recorder.record(async () => {}));
	});

	// it can be used again after errors.
	await assert.rejects(recorder.record(async () => { throw new Error('test'); }), /test/);
	await recorder.record(async () => {});
});

test('settings can be overridden without changing those of the user', async () => {
	const before = JSON.stringify(core.view.config);

	await core.with_config({ overwriteFiles: false, exportDirectory: 'other' }, async () => {
		assert.equal(core.config.overwriteFiles, false);
		assert.equal(core.config.exportDirectory, 'other');
		assert.equal(core.config.exportTextureFormat, core.view.config.exportTextureFormat);
		assert.equal(core.view.config.exportDirectory, directory);
		await assert.rejects(core.with_config({}, async () => {}));
	});

	await assert.rejects(core.with_config({ overwriteFiles: false }, async () => { throw new Error('test'); }), /test/);
	assert.equal(core.config, core.view.config);
	assert.equal(JSON.stringify(core.view.config), before);
});

test('table definitions include what columns refer to', () => {
	const DBDParser = require_source('db/DBDParser');
	const BufferWrapper = require_source('buffer');

	const definition = 'COLUMNS\nint ID\nint<Map::ID> MapID\nlocstring Name_lang\n\nLAYOUT 12345678\nBUILD 1.0.0.1\n$id$ID<32>\nMapID<u16>[2]\nName_lang\n';
	const { fields } = new DBDParser(new BufferWrapper(Buffer.from(definition))).getStructure('1.0.0.1', '');

	assert.deepEqual([...fields].map(field => [field.name, field.reference]), [['ID', null], ['MapID', 'Map::ID'], ['Name_lang', null]]);
});

test('operations are described for callers', () => {
	const { operations } = require_source('api');
	const check = (name, schema) => {
		for (const [key, property] of Object.entries(schema.properties ?? {})) {
			assert.ok(property.type, name + '.' + key + ' has no type');
			check(name + '.' + key, property);
			if (property.items)
				check(name + '.' + key + '[]', property.items);
		}

		for (const key of schema.required ?? [])
			assert.ok(schema.properties[key], name + '.' + key + ' is required, but does not exist');
	};

	for (const [name, { description, params, run }] of Object.entries(operations)) {
		assert.ok(description.length > 0 && typeof run === 'function');
		assert.equal(params.type, 'object');
		check(name, params);
	}

	assert.doesNotThrow(() => JSON.stringify(operations));
});

test('calls without a game explain what to do', async () => {
	const { call } = require_source('api');

	await assert.rejects(call('search_models', { query: 'murloc' }), { code: 'NO_GAME' });
	await assert.rejects(call('export_table', { table: 'Map', format: 'CSV' }), { code: 'NO_GAME' });
	await assert.rejects(call('open_game'), { code: 'INVALID' });
	await assert.rejects(call('open_game', { path: directory }), { code: 'NOT_FOUND' });
	await assert.rejects(call('nothing'), { code: 'NOT_FOUND' });
	await assert.rejects(call('toString'), { code: 'NOT_FOUND' });

	const status = await call('get_status');
	assert.equal(status.game, null);
	assert.equal(status.is_busy, false);
	assert.equal(status.export_directory, directory);
});

test('calls wait for each other, but not for the user', async () => {
	const { call, operations } = require_source('api');
	const events = [];

	operations.test = {
		description: 'test',
		params: { type: 'object', properties: { name: { type: 'string' } } },
		run: async ({ name }) => {
			events.push('start ' + name);
			assert.equal(core.view.isBusy, 1);
			await new Promise(resolve => setTimeout(resolve, 10));
			events.push('end ' + name);

			if (name === 'a')
				throw new Error('test');
		}
	};

	try {
		const [first, second, status] = await Promise.allSettled([call('test', { name: 'a' }), call('test', { name: 'b' }), call('get_status')]);
		assert.deepEqual(events, ['start a', 'end a', 'start b', 'end b']);
		assert.deepEqual(JSON.parse(JSON.stringify(first.reason)), { code: 'FAILED', message: 'test' });
		assert.equal(second.status, 'fulfilled');
		assert.equal(status.status, 'fulfilled');
		assert.equal(core.view.isBusy, 0);

		core.view.isBusy++;
		await assert.rejects(call('test', { name: 'c' }), { code: 'BUSY' });
		core.view.isBusy--;

		await assert.rejects(call('test', { name: 'd' }, { signal: AbortSignal.abort() }));
		assert.equal(events.length, 4);
	} finally {
		delete operations.test;
	}
});

test('only options which make a difference for a format are reported', () => {
	const { get_export_options } = require_source('api/export-session');

	const glb = get_export_options({ format: 'GLB', options: { animations: true, metadata: true, related_files: false } });
	assert.equal(glb.options.animations, true);
	assert.equal(glb.options.textures, core.view.config.modelsExportTextures);
	assert.ok(!('metadata' in glb.options) && !('related_files' in glb.options));
	assert.deepEqual(glb.ignored_options, ['metadata']);

	const obj = get_export_options({ format: 'OBJ', options: { metadata: true } });
	assert.equal(obj.options.metadata, true);
	assert.equal(obj.ignored_options, undefined);
});

test('animations can be chosen by name', async () => {
	const { call } = require_source('api');
	const { get_export_options } = require_source('api/export-session');

	const animations = ['Run', { name: 'Stand', as: 'idle' }];
	const { options } = get_export_options({ format: 'GLB', options: { animations } });
	assert.deepEqual(options.animations, animations);
	assert.equal(core.config.modelsExportAnimationList, undefined);

	const run = animations => call('export_models', { models: [{ model: 1 }], format: 'GLB', options: { animations } });
	for (const list of [[], [''], [{ as: 'idle' }], [{ name: 'Stand', to: 'idle' }], 'Run'])
		await assert.rejects(run(list), { code: 'INVALID' }, JSON.stringify(list));

	await assert.rejects(run(animations), { code: 'NO_GAME' });
});

test('units and front are those of the files, which not all formats can change', () => {
	const { get_export_options } = require_source('api/export-session');
	const get = params => {
		const { units, front, ignored_options } = get_export_options(params);
		return [units, front, ignored_options];
	};

	assert.deepEqual(get({ format: 'GLB' }), ['yards', '+X', undefined]);
	assert.deepEqual(get({ format: 'GLB', units: 'metres', front: '-Y' }), ['metres', '-Y', undefined]);
	assert.deepEqual(get({ format: 'OBJ', units: 'metres', front: '+X' }), ['yards', '+X', ['units']]);

	try {
		Object.assign(core.view.config, { exportUnits: 'metres', exportFront: '+Y' });
		assert.deepEqual(get({ format: 'BLEND', units: 'yards' }), ['yards', '+Y', undefined]);
		assert.deepEqual(get({ format: 'STL' }), ['yards', '+X', undefined]);
	} finally {
		Object.assign(core.view.config, { exportUnits: 'yards', exportFront: '+X' });
	}
});

test('textures which fail do not stop the others', async () => {
	const { exportFiles } = require_source('ui/texture-exporter');
	const BLPFile = require_source('casc/blp');
	const BufferWrapper = require_source('buffer');

	// 2 x 2 pixels without compression, after a header of 148 bytes.
	const data = Buffer.alloc(148 + 16, 0x80);
	data.fill(0, 0, 148);
	data.write('BLP2', 0, 'latin1');
	data.writeUInt32LE(1, 4);
	data.set([3, 8, 8, 0], 8);
	data.writeUInt32LE(2, 12);
	data.writeUInt32LE(2, 16);
	data.writeUInt32LE(148, 20);
	data.writeUInt32LE(16, 84);

	const [broken, valid] = ['broken', 'valid'].map(name => path.join(directory, name + '.blp'));
	fs.writeFileSync(broken, 'nothing');
	fs.writeFileSync(valid, data);

	await exportFiles([broken, valid], true);
	assert.equal(core.view.isBusy, 0);
	assert.ok(!fs.existsSync(broken.replace('.blp', '.png')));
	assert.deepEqual(fs.readFileSync(valid.replace('.blp', '.png')), new BLPFile(new BufferWrapper(data)).toPNG(core.view.config.exportChannelMask).raw);
});

test('nothing is exported outside of the export directory', () => {
	const { get_directory, get_subfolder, is_valid_name } = require_source('api/export-folders');

	assert.equal(get_directory(), directory);
	assert.equal(get_directory('a/b c'), path.join(directory, 'a', 'b c'));
	assert.equal(get_directory('a/../b'), path.join(directory, 'b'));
	assert.equal(get_directory('..a'), path.join(directory, '..a'));

	assert.equal(get_directory(path.join(directory, 'a')), path.join(directory, 'a'));

	for (const folder of ['..', '../other', 'a/../../b', '/tmp', 'C:/Windows', 'C:other', '\\\\server\\share', 'a:b', 'a./b', 'a /b', directory + '_2'])
		assert.throws(() => get_directory(folder), { code: 'INVALID' }, folder);

	assert.equal(get_subfolder(undefined, 'a/b'), path.join('a', 'b'));
	assert.equal(get_subfolder('a', '../a/b/'), 'b');
	assert.equal(get_subfolder('a', '.'), '');

	// not even those which would be allowed for all files.
	for (const folder of ['..', '../b', 'b/../..', 'C:/Windows', 'C:other', 'a:b', 'a./b'])
		assert.throws(() => get_subfolder('a', folder), { code: 'INVALID' }, folder);

	for (const name of ['wing flap', '1', 'v1.0', '.a'])
		assert.equal(is_valid_name(name), true, name);

	for (const name of ['', '.', '..', 'a/b', 'a\\b', 'a:b', 'a?', 'a.', 'a '])
		assert.equal(is_valid_name(name), false, name);
});

test('the user can allow other folders to export to', async t => {
	const { call } = require_source('api');
	const { get_directory } = require_source('api/export-folders');
	const other = fs.mkdtempSync(path.join(os.tmpdir(), 'wow_export_other_'));
	const game = path.join(other, 'my game');

	t.after(() => {
		core.view.config.assistantExportFolders = [];
		fs.rmSync(other, { recursive: true, force: true });
	});

	assert.deepEqual((await call('get_status')).other_export_folders, []);
	assert.throws(() => get_directory(game), ({ code, details }) => code === 'INVALID' && details.export_directory === directory);

	// what is not a full path could be anywhere.
	core.view.config.assistantExportFolders = ['', 'relative', game];
	assert.deepEqual((await call('get_status')).other_export_folders, [game]);

	// it does not have to exist yet.
	assert.equal(get_directory(game), game);
	assert.equal(get_directory(path.join(game, 'models', '..', 'creatures')), path.join(game, 'creatures'));
	assert.equal(get_directory('a'), path.join(directory, 'a'));

	for (const folder of [other, game + '2', path.join(game, '..', 'x'), path.join(game, 'a:b')])
		assert.throws(() => get_directory(folder), { code: 'INVALID' }, folder);
});

test('links do not lead out of the folders to export to', t => {
	const { get_directory } = require_source('api/export-folders');
	const other = fs.mkdtempSync(path.join(os.tmpdir(), 'wow_export_other_'));
	const link = path.join(directory, 'link');
	fs.symlinkSync(other, link, 'junction');

	t.after(() => {
		core.view.config.assistantExportFolders = [];
		fs.unlinkSync(link);
		fs.rmSync(other, { recursive: true, force: true });
	});

	for (const folder of ['link', 'link/a/b', path.join(link, 'a')])
		assert.throws(() => get_directory(folder), ({ code, message }) => code === 'INVALID' && message.includes('is a link'), folder);

	assert.equal(get_directory('link/../a'), path.join(directory, 'a'));

	// the link is fine if the user has allowed what it leads to.
	core.view.config.assistantExportFolders = [other];
	assert.equal(get_directory('link/a'), path.join(link, 'a'));

	// a folder which is allowed can be a link itself.
	core.view.config.assistantExportFolders = [link];
	assert.equal(get_directory(path.join(link, 'a')), path.join(link, 'a'));

	// this does not exist anymore.
	fs.rmSync(other, { recursive: true, force: true });
	core.view.config.assistantExportFolders = [];
	assert.throws(() => get_directory('link/a'));
});
