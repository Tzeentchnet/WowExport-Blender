/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// Makes the API available to other programs on this computer, such as the MCP server in `mcp`
// which AI assistants use. This is a named pipe on Windows and a socket file on other systems,
// which unlike a port can't be reached by websites or other computers.
//
// Each connection is for one request. Messages are lines of JSON:
// - Request: { call, params, id }, or { cancel: id } to cancel one from another connection.
// - Response: any number of { progress: { message, current, total } }, then { result } or { error }.
//
// Closing the connection also cancels the request.
const net = require('net');
const os = require('os');
const fs = require('fs');
const path = require('path');
const core = require('../core');
const log = require('../log');
const constants = require('../constants');
const { call, ApiError } = require('./index');

const MAX_REQUEST_LENGTH = 1024 * 1024;
const PROGRESS_INTERVAL = 500;

let server = null;

const connections = new Set();
const running = new Map();

/**
 * Get the address of the copy of the application in a directory, as there can be several.
 * Programs have to find it in the same way, see `mcp/src/app.rs`.
 * @param {string} directory
 * @returns {string}
 */
const get_address = (directory) => {
	try {
		directory = fs.realpathSync.native(directory);
	} catch {
		// not supported by all drives.
	}

	// 64-bit FNV-1a
	let hash = 0xCBF29CE484222325n;
	for (const byte of Buffer.from(directory, 'utf8'))
		hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001B3n);

	const name = hash.toString(16).padStart(16, '0');
	return process.platform === 'win32'
		? '\\\\.\\pipe\\wowexport-blender-' + name
		: path.join(os.homedir(), '.wowexport-blender', name + '.sock');
};

/**
 * Get a function which reports the progress of a request, both to the program it is from
 * and in the interface, as this can't be used for anything else in the meantime.
 * @param {function(object): void} send
 * @param {AbortController} controller
 */
const create_progress = (send, controller) => {
	let last_time = 0;

	return progress => {
		if (Date.now() - last_time < PROGRESS_INTERVAL)
			return;

		last_time = Date.now();
		send({ progress });

		// only exports can be cancelled.
		const options = progress.total === undefined ? null : { 'Cancel': () => controller.abort() };
		core.setToast('progress', 'AI assistant: ' + progress.message, options, -1, false);
	};
};

const run_request = async (request, send, controller) => {
	if (!core.view.config.allowAssistants)
		throw new ApiError('DISABLED', 'Access for AI assistants is turned off in the settings of WowExport-Blender.');

	if (request === null || typeof request !== 'object' || (typeof request.call !== 'string' && request.cancel === undefined))
		throw new ApiError('INVALID', 'The request is not valid.');

	if (request.cancel !== undefined) {
		running.get(request.cancel)?.abort();
		return {};
	}

	if (request.id !== undefined)
		running.set(request.id, controller);

	const toast = core.view.toast;
	try {
		return await call(request.call, request.params ?? {}, { on_progress: create_progress(send, controller), signal: controller.signal });
	} finally {
		running.delete(request.id);

		if (core.view.toast !== toast && core.view.toast?.type === 'progress')
			core.hideToast();
	}
};

const answer = async (connection, line) => {
	const controller = new AbortController();
	const send = message => connection.writable && connection.write(JSON.stringify(message) + '\n');

	connection.once('close', () => controller.abort());

	try {
		let request;
		try {
			request = JSON.parse(line);
		} catch {
			throw new ApiError('INVALID', 'The request is not JSON.');
		}

		send({ result: await run_request(request, send, controller) });
	} catch (e) {
		send({ error: ApiError.from(e) });
	}

	connection.end();
};

const handle_connection = (connection) => {
	let line = '';
	let has_request = false;

	connections.add(connection);
	connection.setEncoding('utf8');
	connection.on('close', () => connections.delete(connection));
	connection.on('error', e => log.write('Connection to API failed: %s', e.message));

	connection.on('data', data => {
		if (has_request)
			return;

		line += data;

		const end = line.indexOf('\n');
		if (end !== -1) {
			has_request = true;
			answer(connection, line.slice(0, end));
		} else if (line.length > MAX_REQUEST_LENGTH) {
			connection.destroy();
		}
	});
};

const listen = (address) => new Promise((resolve, reject) => {
	server.once('error', reject);
	server.listen(address, () => {
		server.off('error', reject);
		server.on('error', e => log.write('API failed: %s', e.message));
		resolve();
	});
});

const is_in_use = (address) => new Promise(resolve => {
	const connection = net.connect(address, () => {
		connection.destroy();
		resolve(true);
	});

	connection.on('error', () => resolve(false));
});

/**
 * Start accepting requests. The application also works without this, so problems are only logged.
 * @param {string} [address]
 */
const start = async (address = get_address(constants.UPDATE.ROOT)) => {
	server = net.createServer(handle_connection);

	try {
		if (process.platform !== 'win32') {
			// other users must not be able to connect.
			await fs.promises.mkdir(path.dirname(address), { recursive: true, mode: 0o700 });

			// remains if the application was not closed properly.
			if (!await is_in_use(address))
				await fs.promises.rm(address, { force: true });
		}

		await listen(address);
		log.write('API is available at %s', address);
	} catch (e) {
		log.write('API is not available: %s', e.message);
		server = null;
	}
};

/**
 * Stop accepting requests, and cancel those which are running.
 */
const stop = () => {
	server?.close();
	server = null;

	for (const connection of connections)
		connection.destroy();
};

module.exports = { get_address, start, stop };
