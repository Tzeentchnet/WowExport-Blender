/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const core = require('../core');
const log = require('../log');
const ApiError = require('./api-error');
const { validate } = require('./params');

/**
 * What the application can do without its interface, for example for AI assistants and scripts.
 * All parameters and results can be converted to JSON.
 * @typedef {object} Operation
 * @property {string} title
 * @property {string} description
 * @property {'application'|'files'} [changes] - What is different afterwards, nothing if left out
 * @property {object} params - Schema of the parameters, see validate()
 * @property {boolean} [is_immediate] - Whether this can be used while something else is running
 * @property {function(object, { on_progress: function, signal?: AbortSignal }): Promise<object>} run
 */

/** @type {Object<string, Operation>} */
const operations = {
	...require('./game').operations,
	...require('./models').operations,
	...require('./creatures').operations,
	...require('./characters').operations,
	...require('./items').operations,
	...require('./mounts-and-pets').operations,
	...require('./textures').operations,
	...require('./sounds').operations,
	...require('./maps').operations,
	...require('./tables').operations,
	...require('./files').operations
};

let queue = Promise.resolve();

const run = async (name, operation, params, context) => {
	try {
		return await operation.run(params, context);
	} catch (e) {
		if (!(e instanceof ApiError))
			log.write('API call %s failed: %s', name, e.stack);

		throw ApiError.from(e);
	}
};

const run_exclusively = async (name, operation, params, context) => {
	if (context.signal?.aborted)
		throw new ApiError('FAILED', 'This was cancelled before it started.');

	// the user can be exporting something, which shares its state with exports from here.
	if (core.view.isBusy > 0)
		throw new ApiError('BUSY', 'The application is busy with something else, try again later.');

	using _lock = core.create_busy_lock();
	return await run(name, operation, params, context);
};

/**
 * Run an operation. If there are several at the same time, they wait for each other.
 * @param {string} name
 * @param {object} [params]
 * @param {object} [options]
 * @param {function({ message: string, current?: number, total?: number }): void} [options.on_progress]
 * @param {AbortSignal} [options.signal] - Cancels exports, which then return what is done
 * @returns {Promise<object>}
 * @throws {ApiError}
 */
const call = async (name, params = {}, { on_progress = () => {}, signal } = {}) => {
	if (!Object.hasOwn(operations, name))
		throw new ApiError('NOT_FOUND', 'There is no operation ' + name + '.', { operations: Object.keys(operations) });

	const operation = operations[name];
	const context = { on_progress, signal };
	const values = validate(operation.params, params);

	if (operation.is_immediate)
		return run(name, operation, values, context);

	const result = queue.then(() => run_exclusively(name, operation, values, context));
	queue = result.catch(() => {});
	return result;
};

module.exports = { operations, call, ApiError };
