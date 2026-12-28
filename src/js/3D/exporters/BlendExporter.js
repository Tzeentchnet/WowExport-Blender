/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const path = require('path');
const { spawn } = require('child_process');
const readline = require('readline');

const core = require('../../core');
const recorder = require('../../export-recorder');
const log = require('../../log');
const constants = require('../../constants');
const generics = require('../../generics');
const blender = require('../../blender');
const staging = require('../../staging');
const ExportHelper = require('../../casc/export-helper');
const { ExportSpace } = require('../ExportSpace');
const WMOExporter = require('./WMOExporter');

const MESSAGE_PREFIX = 'WOW_EXPORT ';
const START_TIMEOUT = 60000;
const EXIT_TIMEOUT = 5000;
const CANCEL_INTERVAL = 200;

// Blender keeps files in memory as others in the batch may share them, until there is this much.
const STAGING_LIMIT = 1024 * 1024 * 1024;

/**
 * Exports .blend files. Files are first exported in another format, which is sent directly to the
 * user's own Blender rather than written to disk. It stays open for the entire batch.
 * @class BlendExporter
 */
class BlendExporter {
	/**
	 * Start Blender. The user is notified if this is not possible.
	 * @returns {Promise<BlendExporter|null>}
	 */
	static async open() {
		using _lock = core.create_busy_lock();
		core.setToast('progress', 'Starting Blender, please wait...', null, -1, false);

		try {
			const exporter = await BlendExporter.start();
			if (exporter === null) {
				core.setToast('error', 'Exporting .blend files requires Blender 5.0 or newer. If it is installed, set the Blender Directory in the settings.', {
					'Open Settings': () => require('../../modules').settings.setActive()
				}, -1);
			}

			return exporter;
		} catch (e) {
			log.write('Failed to start Blender: %s', e.message);
			core.setToast('error', 'Blender could not be started.', { 'View Log': () => log.openRuntimeLog() }, -1);
			return null;
		}
	}

	/**
	 * Start Blender without notifying the user.
	 * @returns {Promise<BlendExporter|null>} null if there is no supported version of it
	 */
	static async start() {
		const install = await blender.get_export_installation();
		if (install === null)
			return null;

		const exporter = new BlendExporter(install);

		try {
			await exporter._start();
			return exporter;
		} catch (e) {
			log.write('%s could not be started: %s', install.name, e.message);
			await exporter.close();

			// it may have stopped working since it was found, so use another one if there is any.
			blender.forget_export_installation();
			const other = await blender.get_export_installation();
			if (other !== null && other.executable !== install.executable)
				return BlendExporter.start();

			throw e;
		}
	}

	/**
	 * Construct a new BlendExporter instance, use BlendExporter.open() or start() instead.
	 * @param {{ executable: string, name: string }} install
	 */
	constructor(install) {
		this.install = install;
		this.process = null;
		this.jobs = new Map();
		this.nextJobID = 1;
		this.stagedFiles = new Set();
		this.stagedSize = 0;
	}

	/**
	 * Export a .blend file.
	 * @param {string} out - Path of the .blend file.
	 * @param {string} staged_ext - Extension of the format to convert from.
	 * @param {ExportHelper} helper
	 * @param {function(string): Promise} write - Exports to the given path, which is in the staging directory.
	 * To have several map tiles in one file, it exports them to the same directory and returns a list of their paths.
	 * @param {number[]} [origin] - Position on the map which becomes the origin of the file.
	 */
	async export(out, staged_ext, helper, write, origin) {
		if (!core.config.overwriteFiles && await generics.fileExists(out)) {
			log.write('Skipping export of %s (file exists, overwrite disabled)', out);
			return;
		}

		// local files can be outside of the export directory.
		const relative = ExportHelper.getRelativeExport(out);
		const is_outside = path.isAbsolute(relative) || relative.startsWith('..');
		const staged = ExportHelper.replaceExtension(path.join(constants.BLENDER.STAGING_DIR, is_outside ? path.basename(out) : relative), staged_ext);

		// start over if Blender crashed on an earlier file.
		if (this.process === null) {
			this._forgetStaged();
			await this._start();
		} else if (this.stagedSize > STAGING_LIMIT) {
			this._forgetStaged();
			await this._send({ reset: true });
		}

		ExportHelper.stagingDirectory = constants.BLENDER.STAGING_DIR;
		staging.set_area({
			directory: constants.BLENDER.STAGING_DIR,
			files: this.stagedFiles,
			reads_dds: true,
			receive: (file, data) => {
				this.stagedSize += data.length;
				return this._send({ file, size: data.length }, data);
			}
		});

		let sources;
		try {
			sources = await write(staged);
		} finally {
			ExportHelper.stagingDirectory = null;
			staging.set_area(null);
		}

		if (core.view.exportCancelled)
			return;

		helper.clearCurrentTask();
		helper.setCurrentTaskName(path.basename(out) + ', saving with ' + this.install.name);

		// OBJ files are always as the game has them, unlike models which have a writer for this.
		const { units, front } = ExportSpace.from_settings();
		const join_tiles = Array.isArray(sources);
		const simple_materials = core.config.exportSimpleMaterials;
		const { warnings, left_out, see_through, contents } = await this._convert(join_tiles ? sources : [staged], out, { units, front, origin, join_tiles, simple_materials });
		for (const warning of warnings)
			recorder.warn('%s: %s', path.basename(out), warning);

		recorder.leave_out(path.basename(out), left_out);
		recorder.add_see_through(see_through);
		recorder.add_contents(out, () => contents);
		recorder.add_file(out);

		helper.clearCurrentTask();
	}

	/**
	 * Close Blender.
	 */
	async close() {
		const process = this.process;
		if (process !== null) {
			// Blender exits once there are no more jobs to read.
			const exited = new Promise(resolve => process.once('exit', resolve));
			const timeout = setTimeout(() => process.kill(), EXIT_TIMEOUT);

			process.stdin.end();
			await exited;
			clearTimeout(timeout);
		}
	}

	/**
	 * Have everything exported again, rather than relying on files that Blender has from earlier.
	 * @private
	 */
	_forgetStaged() {
		this.stagedFiles.clear();
		this.stagedSize = 0;
		WMOExporter.clearCache();
	}

	/**
	 * Send a message to Blender, optionally followed by data.
	 * @private
	 * @param {object} message
	 * @param {Buffer} [data]
	 * @returns {Promise} resolves once it can be sent more. If Blender has exited, this is
	 * noticed when converting.
	 */
	async _send(message, data) {
		const stdin = this.process?.stdin;
		if (!stdin?.writable)
			return;

		const line = Buffer.from(JSON.stringify(message) + '\n', 'utf8');
		await new Promise(resolve => {
			if (data?.length > 0) {
				stdin.write(line);
				stdin.write(data, resolve);
			} else {
				stdin.write(line, resolve);
			}
		});
	}

	/**
	 * Start the background process.
	 * @private
	 * @returns {Promise} resolves when it is ready for jobs.
	 */
	_start() {
		log.write('Starting %s for .blend exports (%s)', this.install.name, this.install.executable);

		return new Promise((resolve, reject) => {
			const args = ['--background', '--factory-startup', '--python-exit-code', '1', '--python', constants.BLENDER.WORKER_SCRIPT];
			const child = spawn(this.install.executable, args, { windowsHide: true });
			this.process = child;

			const timeout = setTimeout(() => {
				reject(new Error('timed out'));
				child.kill();
			}, START_TIMEOUT);

			const on_exit = (reason) => {
				clearTimeout(timeout);
				if (this.process === child)
					this.process = null;

				const error = new Error('Blender exited unexpectedly (' + reason + ')');
				reject(error);

				for (const job of this.jobs.values())
					job.reject(error);

				this.jobs.clear();
			};

			child.on('error', e => on_exit(e.message));
			child.on('exit', (code, signal) => on_exit(signal ?? 'code ' + code));

			// writing to a process which has exited, handled by the exit event.
			child.stdin.on('error', () => {});

			const on_line = (line) => {
				if (!line.startsWith(MESSAGE_PREFIX)) {
					if (line.trim().length > 0)
						log.write('[Blender] %s', line);

					return;
				}

				const message = JSON.parse(line.substring(MESSAGE_PREFIX.length));
				if (message.ready) {
					clearTimeout(timeout);
					resolve();
					return;
				}

				const job = this.jobs.get(message.id);
				this.jobs.delete(message.id);

				if (message.error)
					job?.reject(new Error(message.error));
				else
					job?.resolve(message);
			};

			readline.createInterface({ input: child.stdout }).on('line', on_line);
			readline.createInterface({ input: child.stderr }).on('line', on_line);
		});
	}

	/**
	 * Convert exported files to a .blend file.
	 * @private
	 * @param {string[]} sources
	 * @param {string} out
	 * @param {object} settings - See ImportSettings of the extension.
	 * @returns {Promise<{ warnings: string[], left_out: Object<string, number>, see_through: { blended?: string[], cut_out?: string[] }, contents: object }>}
	 */
	async _convert(sources, out, settings) {
		if (this.process === null)
			throw new Error('Blender exited unexpectedly');

		const id = this.nextJobID++;
		const result = new Promise((resolve, reject) => this.jobs.set(id, { resolve, reject }));

		// large files can take a while, so allow them to be interrupted.
		const cancel = setInterval(() => {
			if (core.view.exportCancelled)
				this.process?.kill();
		}, CANCEL_INTERVAL);

		try {
			this._send({ id, sources, out, settings });
			return await result;
		} finally {
			clearInterval(cancel);
		}
	}
}

module.exports = BlendExporter;
