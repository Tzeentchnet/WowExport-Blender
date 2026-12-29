/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>
	License: MIT

	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */
const fs = require('fs');
const staging = require('./staging');
const recorder = require('./export-recorder');

// lines are collected up to this length, as writing each to the stream is slow.
const BATCH_LENGTH = 256 * 1024;

class FileWriter {
	/**
	 * Construct a new FileWriter instance.
	 * @param {string} file 
	 * @param {string} encoding 
	 */
	constructor(file, encoding = 'utf8') {
		if (staging.contains(file)) {
			this.file = file;
			this.lines = [];
			return;
		}

		try {
			this.stream = fs.createWriteStream(file, { flags: 'w', encoding });
		} catch (e) {
			if (e.code === 'EISDIR') {
				fs.rmSync(file, { recursive: true });
				this.stream = fs.createWriteStream(file, { flags: 'w', encoding });
			} else {
				throw e;
			}
		}

		// without a listener, errors of the stream would end the application.
		this.error = null;
		this.stream.on('error', e => {
			this.error = e;
			this._drain();
		});

		this.file = file;
		this.blocked = false;
		this.resolver = null;
		this.pending = '';
		this.flush_timer = null;
	}

	/**
	 * Write a line to the file.
	 * @param {string} line 
	 * @returns {Promise}
	 */
	writeLine(line) {
		return this.write(line + '\n');
	}

	/**
	 * Write text to the file, without ending the line.
	 * @param {string} text
	 */
	async write(text) {
		if (this.lines) {
			this.lines.push(text);
			return;
		}

		this.pending += text;

		if (this.pending.length >= BATCH_LENGTH) {
			if (this.blocked)
				await new Promise(resolve => this.resolver = resolve);

			if (this.error)
				throw this.error;

			this._flush();
		} else {
			// write what was collected once the caller is busy with something else.
			this.flush_timer ??= setImmediate(() => this._flush());
		}
	}

	/**
	 * Write the collected lines to the stream.
	 */
	_flush() {
		clearImmediate(this.flush_timer);
		this.flush_timer = null;

		if (this.pending.length === 0)
			return;

		const result = this.stream.write(this.pending);
		this.pending = '';

		if (!result && !this.blocked) {
			this.blocked = true;
			this.stream.once('drain', () => this._drain());
		}
	}

	_drain() {
		this.blocked = false;
		this.resolver?.();
	}

	/**
	 * Write what is left and close the file.
	 * @returns {Promise} resolves once the file is complete, rejects if it could not be written.
	 */
	async close() {
		if (this.lines) {
			await staging.write(this.file, Buffer.from(this.lines.join(''), 'utf8'));
			return;
		}

		this._flush();

		if (this.error === null) {
			await new Promise(resolve => {
				this.stream.once('close', resolve);
				this.stream.end();
			});
		}

		if (this.error)
			throw this.error;

		recorder.add_file(this.file);
	}
}

module.exports = FileWriter;