/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>
	License: MIT
 */
const path = require('path');
const { spawn } = require('child_process');
const readline = require('readline');

const core = require('../../core');
const log = require('../../log');
const constants = require('../../constants');
const generics = require('../../generics');
const blender = require('../../blender');
const ExportHelper = require('../../casc/export-helper');

const MESSAGE_PREFIX = 'WOW_EXPORT ';
const START_TIMEOUT = 60000;
const EXIT_TIMEOUT = 5000;
const CANCEL_INTERVAL = 200;

/**
 * Exports .blend files. Files are first exported in another format to a staging directory,
 * and then converted by the user's own Blender, which stays open for the entire batch.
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

		let exporter = null;
		try {
			const [install] = await blender.find_supported_installations();
			if (install === undefined) {
				core.setToast('error', 'Exporting .blend files requires Blender 5.0 or newer. If it is installed, set the Blender Directory in the settings.', {
					'Open Settings': () => require('../../modules').settings.setActive()
				}, -1);
				return null;
			}

			// remove anything left behind if we were closed during an export.
			await generics.deleteDirectory(constants.BLENDER.STAGING_DIR);

			exporter = new BlendExporter(install);
			await exporter._start();
			return exporter;
		} catch (e) {
			log.write('Failed to start Blender: %s', e.message);
			core.setToast('error', 'Blender could not be started.', { 'View Log': () => log.openRuntimeLog() }, -1);

			await exporter?.close();
			return null;
		}
	}

	/**
	 * Construct a new BlendExporter instance, use BlendExporter.open() instead.
	 * @param {{ executable: string, name: string }} install
	 */
	constructor(install) {
		this.install = install;
		this.process = null;
		this.jobs = new Map();
		this.nextJobID = 1;
	}

	/**
	 * Export a .blend file.
	 * @param {string} out - Path of the .blend file.
	 * @param {string} staged_ext - Extension of the format to convert from.
	 * @param {ExportHelper} helper
	 * @param {function(string): Promise} write - Exports to the given path, which is in the staging directory.
	 */
	async export(out, staged_ext, helper, write) {
		if (!core.view.config.overwriteFiles && await generics.fileExists(out)) {
			log.write('Skipping export of %s (file exists, overwrite disabled)', out);
			return;
		}

		// local files can be outside of the export directory.
		const relative = ExportHelper.getRelativeExport(out);
		const is_outside = path.isAbsolute(relative) || relative.startsWith('..');
		const staged = ExportHelper.replaceExtension(path.join(constants.BLENDER.STAGING_DIR, is_outside ? path.basename(out) : relative), staged_ext);

		ExportHelper.stagingDirectory = constants.BLENDER.STAGING_DIR;
		try {
			await write(staged);
		} finally {
			ExportHelper.stagingDirectory = null;
		}

		if (core.view.exportCancelled)
			return;

		helper.clearCurrentTask();
		helper.setCurrentTaskName(path.basename(out) + ', saving with ' + this.install.name);

		const warnings = await this._convert(staged, out);
		for (const warning of warnings)
			log.write('%s: %s', path.basename(out), warning);

		helper.clearCurrentTask();
	}

	/**
	 * Close Blender and remove temporary files.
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

		await generics.deleteDirectory(constants.BLENDER.STAGING_DIR);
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
					job?.resolve(message.warnings);
			};

			readline.createInterface({ input: child.stdout }).on('line', on_line);
			readline.createInterface({ input: child.stderr }).on('line', on_line);
		});
	}

	/**
	 * Convert an exported file to a .blend file.
	 * @private
	 * @param {string} source
	 * @param {string} out
	 * @returns {Promise<string[]>} warnings
	 */
	async _convert(source, out) {
		// start over if Blender crashed on an earlier file.
		if (this.process === null)
			await this._start();

		const id = this.nextJobID++;
		const result = new Promise((resolve, reject) => this.jobs.set(id, { resolve, reject }));

		// large files can take a while, so allow them to be interrupted.
		const cancel = setInterval(() => {
			if (core.view.exportCancelled)
				this.process?.kill();
		}, CANCEL_INTERVAL);

		try {
			this.process.stdin.write(JSON.stringify({ id, source, out }) + '\n');
			return await result;
		} finally {
			clearInterval(cancel);
		}
	}
}

module.exports = BlendExporter;
