/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
// Exports models with Blender as usual, and from the same data with the prototype.
// TEST_GAME_PATH=<game> node run.js <output directory> <seed.blend> <model.m2>...
const fs = require('fs');
const path = require('path');
const { require_source, start, preload } = require('../../tests/headless');
const { BlendFile } = require('./blend-file');
const { ModelBuilder } = require('./model-to-blend');

const ROUNDS = 5;
const [directory, seed_file, ...models] = process.argv.slice(2);

const median = list => list.sort((a, b) => a - b)[Math.floor(list.length / 2)].toFixed(0) + ' ms';

const main = async () => {
	fs.mkdirSync(directory, { recursive: true });
	start(path.resolve(directory));
	await preload();

	const { call } = require_source('api');
	const M2Exporter = require_source('3D/exporters/M2Exporter');
	const GLTFWriter = require_source('3D/writers/GLTFWriter');
	await call('open_game', { path: process.env.TEST_GAME_PATH, product: 'wow' });

	let captured, started, loading;
	const { exportAsGLTF } = M2Exporter.prototype;
	M2Exporter.prototype.exportAsGLTF = function (...args) {
		started = performance.now();
		return exportAsGLTF.apply(this, args);
	};

	const { write } = GLTFWriter.prototype;
	GLTFWriter.prototype.write = function (...args) {
		loading = performance.now() - started;
		captured = this;
		return write.apply(this, args);
	};

	const seed = fs.readFileSync(seed_file);
	const options = { textures: true, animations: true, attachments: false, cameras: false, particles: false, collision: false, creature_scale: false };

	for (const model of models) {
		const report = await call('export_models', { models: [{ model }], format: 'BLEND', options });
		if (report.failed > 0)
			throw new Error(JSON.stringify(report.results));

		const { output } = report.results[0];
		const build = [], compress = [];
		let builder, raw, file;
		for (let i = 0; i < ROUNDS; i++) {
			const begin = performance.now();
			builder = new ModelBuilder(seed, captured, true);
			raw = builder.build();
			const built = performance.now();
			file = await BlendFile.compress(raw);
			build.push(built - begin);
			compress.push(performance.now() - built);
		}

		const direct = output.replace('.blend', '.direct.blend');
		fs.writeFileSync(direct, file);
		console.log(JSON.stringify({
			output, direct, load: loading.toFixed(0) + ' ms', build: median(build), compress: median(compress),
			size: [fs.statSync(output).size, file.length], warnings: [...builder.warnings]
		}));
	}

	require_source('mmap').release_virtual_files();
	process.exit(0);
};

main().catch(e => {
	console.error(e);
	process.exit(1);
});
