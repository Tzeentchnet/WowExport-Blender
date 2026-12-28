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

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wow_export_mtl_'));
after(() => fs.rmSync(directory, { recursive: true, force: true }));

const core = start(directory);

const MTLWriter = require_source('3D/writers/MTLWriter');

const write = async (files) => {
	const writer = new MTLWriter(path.join(directory, 'creatures', 'guard.mtl'));
	files.forEach((file, index) => writer.addMaterial('mat_' + index, file));
	await writer.write();

	return [...fs.readFileSync(writer.out, 'utf8').matchAll(/^map_Kd (.+)$/gm)].map(match => match[1].trim());
};

test('textures in other folders are found by all software', async () => {
	// this is what paths look like on Windows, with either setting.
	for (const path_format of ['win32', 'posix']) {
		core.view.config.pathFormat = path_format;
		assert.deepEqual(await write(['guard_data-1.png', '..\\item\\head\\helm.png', '../item/head/helm 2.png']), ['guard_data-1.png', '../item/head/helm.png', '../item/head/helm 2.png']);
	}
});

test('absolute paths of textures are those of the system', async () => {
	core.view.config.enableAbsoluteMTLPaths = true;
	assert.deepEqual(await write([path.join('..', 'item', 'helm.png')]), [path.join(directory, 'item', 'helm.png')]);
	core.view.config.enableAbsoluteMTLPaths = false;
});
