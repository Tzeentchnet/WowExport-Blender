/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const child_process = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { require_source, start } = require('./headless');

const EXECUTABLES = { win32: 'blender.exe', darwin: 'Contents/MacOS/Blender' };

let core;
let blender;
let staging;
let directory;
let version;
let probed;
let broken;

// a folder which looks like it contains Blender.
const create_installation = name => {
	const file = path.join(directory, name, EXECUTABLES[process.platform] ?? 'blender');
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, '');
	return { directory: path.join(directory, name), executable: file };
};

before(() => {
	// the application resolves paths, and temporary folders can be links or have short names.
	directory = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'wow_export_blender_')));
	core = start(directory);

	// nothing is actually run, and only the installations of these tests are found.
	child_process.execFile = (file, args, options, callback) => {
		const is_ours = file.startsWith(directory);
		if (is_ours)
			probed++;

		setImmediate(callback, null, is_ours && file !== broken ? 'Blender ' + version : '', '');
	};

	blender = require_source('blender');
	staging = require_source('staging');
});

beforeEach(() => {
	probed = 0;
	version = '5.2.0';
	broken = null;
	process.env.PATH = '';
	core.view.config.blenderDirectory = '';
	blender.forget_export_installation();
});

after(() => fs.rmSync(directory, { recursive: true, force: true }));

test('Blender is only searched for once', async () => {
	const install = create_installation('once');
	core.view.config.blenderDirectory = install.directory;

	const first = await blender.get_export_installation();
	assert.equal(first.executable, install.executable);
	assert.equal(first.name, 'Blender 5.2.0');
	assert.equal(await blender.get_export_installation(), first);
	assert.equal(probed, 1);

	blender.forget_export_installation();
	await blender.get_export_installation();
	assert.equal(probed, 2);

	// installing the extension always looks for all of them.
	await blender.find_supported_installations();
	assert.equal(probed, 3);
});

test('Blender is searched for again if it was updated, removed or configured', async () => {
	const [first, second] = [create_installation('first'), create_installation('second')];
	core.view.config.blenderDirectory = first.directory;
	assert.equal((await blender.get_export_installation()).executable, first.executable);

	version = '5.3.0';
	fs.utimesSync(first.executable, new Date(), new Date(Date.now() + 60000));
	assert.equal((await blender.get_export_installation()).name, 'Blender 5.3.0');

	core.view.config.blenderDirectory = second.directory;
	assert.equal((await blender.get_export_installation()).executable, second.executable);

	fs.rmSync(second.executable);
	assert.notEqual((await blender.get_export_installation())?.executable, second.executable);
});

test('Blender is searched for each time until a supported version is found', async () => {
	const install = create_installation('unsupported');
	core.view.config.blenderDirectory = install.directory;

	version = '4.5.0';
	assert.equal(await blender.get_export_installation(), null);

	version = '5.0.0';
	assert.equal((await blender.get_export_installation()).executable, install.executable);
});

test('Blender is used once it is added to the configured directory', async () => {
	const detected = create_installation('detected');
	process.env.PATH = detected.directory;
	core.view.config.blenderDirectory = path.join(directory, 'configured');
	assert.equal((await blender.get_export_installation()).executable, detected.executable);

	const configured = create_installation('configured');
	assert.equal((await blender.get_export_installation()).executable, configured.executable);
});

test('exports use another Blender if the one from before no longer starts', async t => {
	const BlendExporter = require_source('3D/exporters/BlendExporter');
	const [first, second] = [create_installation('stopped'), create_installation('working')];
	process.env.PATH = second.directory;
	core.view.config.blenderDirectory = first.directory;

	t.mock.method(BlendExporter.prototype, '_start', async function () {
		if (this.install.executable === broken)
			throw new Error('missing files');
	});

	assert.equal((await BlendExporter.start()).install.executable, first.executable);

	broken = first.executable;
	assert.equal((await BlendExporter.start()).install.executable, second.executable);

	broken = second.executable;
	fs.rmSync(first.executable);
	assert.equal(await BlendExporter.start(), null);

	// one which reports its version, but does not start either.
	broken = null;
	t.mock.method(BlendExporter.prototype, '_start', async () => { throw new Error('missing files'); });
	await assert.rejects(BlendExporter.start(), /missing files/);
});

test('metadata is only indented when it is written to disk', async () => {
	const JSONWriter = require_source('3D/writers/JSONWriter');
	const area = path.join(directory, 'staging');
	const data = { groups: [{ id: 1, name: 'exterior' }], missing: undefined };
	const received = new Map();

	const write = async (file) => {
		const json = new JSONWriter(file);
		json.data = data;
		await json.write();
	};

	staging.set_area({ directory: area, files: new Set(), receive: async (file, content) => received.set(file, content.toString()) });
	try {
		await write(path.join(area, 'staged.json'));
		await write(path.join(directory, 'disk.json'));
	} finally {
		staging.set_area(null);
	}

	assert.deepEqual([...received], [[path.join(area, 'staged.json'), JSON.stringify(data) + '\n']]);
	assert.equal(fs.readFileSync(path.join(directory, 'disk.json'), 'utf8'), JSON.stringify(data, null, '\t') + '\n');
});
