/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
// Exports models to .blend files as usual, and with the prototype.
// TEST_GAME_PATH=<game> node run.js <output directory> <rounds> <model.m2 or its ID>...
const fs = require('fs');
const path = require('path');
const { require_source, start, preload } = require('../../tests/headless');
const { write_scene } = require('./scene-writer');

const [directory, rounds, ...models] = process.argv.slice(2);
const MODES = ['gltf', 'scene'];

const main = async () => {
	fs.mkdirSync(directory, { recursive: true });
	const core = start(path.resolve(directory));
	require_source('constants').BLENDER.WORKER_SCRIPT = path.join(__dirname, 'worker.py');

	let blender_times = {};
	const log = require_source('log');
	log.write = (format, line) => {
		if (format === '[Blender] %s' && line.startsWith('TIME '))
			blender_times = JSON.parse(line.substring(5));
	};

	await preload();
	const { call } = require_source('api');
	const GLTFWriter = require_source('3D/writers/GLTFWriter');
	const M2Exporter = require_source('3D/exporters/M2Exporter');
	const BlendExporter = require_source('3D/exporters/BlendExporter');
	const BufferWrapper = require_source('buffer');
	const listfile = require_source('casc/listfile');
	await call('open_game', { path: process.env.TEST_GAME_PATH, product: 'wow' });

	// one Blender for everything, as starting it takes longer than most models.
	const blender = await BlendExporter.start();
	const { close } = BlendExporter.prototype;
	BlendExporter.start = async () => blender;
	BlendExporter.prototype.close = async () => {};

	let mode, times;
	const measure = (owner, name, key, replace) => {
		const original = owner[name];
		owner[name] = async function (...args) {
			const begin = performance.now();
			try {
				return await (replace?.(this, ...args) ?? original.apply(this, args));
			} finally {
				times[key] = (performance.now() - begin) / 1000;
			}
		};
	};

	measure(M2Exporter.prototype, 'exportAsGLTF', 'load');
	measure(BlendExporter.prototype, '_convert', 'blender');
	measure(GLTFWriter.prototype, 'write', 'write', model => {
		if (mode !== 'scene')
			return undefined;

		const scene = write_scene(model);
		times.size = scene.length / 1e6;
		return new BufferWrapper(scene).writeToFile(model.out.replace(/\.[^.]+$/, '.glb'));
	});

	const { _send } = BlendExporter.prototype;
	BlendExporter.prototype._send = function (message, data) {
		times.size = data ? data.length / 1e6 : times.size;
		return _send.call(this, message, data);
	};

	let failed = 0;
	for (const model of models) {
		const id = /^\d+$/.test(model) ? Number(model) : listfile.getByFilename(model);
		const results = { gltf: [], scene: [] };
		for (let round = 0; round < Number(rounds); round++) {
			for (mode of MODES) {
				times = {};
				blender._forgetStaged();
				await blender._send({ reset: true });
				const { results: [result] } = await call('export_models', { models: [{ model: id }], format: 'BLEND', folder: mode + '/' + id, options: { animations: true, textures: true, attachments: false, cameras: false, particles: false } });
				if (!result.ok) {
					failed++;
					console.log(id, mode, JSON.stringify(result).substring(0, 300));
					continue;
				}

				times.load -= times.write;
				results[mode].push({ ...times, ...blender_times, total: times.load + times.write + times.blender });
			}
		}

		const get = (name, key) => results[name].map(e => e[key] ?? 0).sort((a, b) => a - b)[Math.floor(results[name].length / 2)] ?? 0;
		if (Number(rounds) > 1)
			console.log(path.basename(listfile.getByID(id) ?? model).padEnd(26) + ['total', 'load', 'write', 'size', 'read', 'actions', 'build'].map(key => `${key} ${get('gltf', key).toFixed(2)} > ${get('scene', key).toFixed(2)}`).join(' | '));
	}

	await close.call(blender);
	console.log('models', models.length, 'failed', failed);
	process.exit(0);
};

main().catch(e => {
	console.error(e);
	process.exit(1);
});
