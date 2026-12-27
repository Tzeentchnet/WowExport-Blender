/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// How other programs use the API. The protocol of the MCP server has its own tests in mcp/tests.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { once } = require('events');
const readline = require('readline');
const { require_source, start } = require('./headless');
const { FILE, create_description, format } = require('../build/update-mcp');

const MCP_PATH = process.env.TEST_MCP_PATH;

let core;
let server;
let operations;
let directory;
let address;
let description;

// an operation which runs until it is cancelled, and reports what it was used with.
const add_test_operation = () => {
	operations.search_models = {
		...operations.search_models,
		run: ({ query }, { on_progress, signal }) => new Promise(resolve => {
			on_progress({ message: 'Waiting', current: 1, total: 2 });
			signal.addEventListener('abort', () => resolve({ query, is_cancelled: true }));

			if (query !== 'wait')
				resolve({ query });
		})
	};
};

// send lines to the server, returns the messages until the connection is closed.
const request = async (...lines) => {
	const connection = net.connect(address);
	for (const line of lines)
		connection.write(typeof line === 'string' ? line : JSON.stringify(line) + '\n');

	const messages = [];
	for await (const line of readline.createInterface({ input: connection }))
		messages.push(JSON.parse(line));

	return messages;
};

const wait_for = async condition => {
	while (!condition())
		await new Promise(resolve => setTimeout(resolve, 5));
};

before(async () => {
	directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wow_export_test_ü_'));
	core = start(directory);
	server = require_source('api/server');
	({ operations } = require_source('api'));
	address = server.get_address(directory);

	// before one of them is replaced.
	description = format(create_description(operations));
	add_test_operation();
	await server.start(address);
});

after(() => {
	server.stop();
	assert.equal(core.view.isBusy, 0);
	fs.rmSync(directory, { recursive: true, force: true });
});

test('the MCP server has the current tools', () => {
	const file = fs.readFileSync(FILE, 'utf8').replaceAll('\r\n', '\n');
	assert.ok(file === description, 'mcp/server.json is outdated, use `npm run update-mcp`');

	const { tools } = JSON.parse(file);
	assert.ok(tools.every(tool => tool.title && tool.description && tool.inputSchema.additionalProperties === false));
	assert.deepEqual(tools.filter(tool => !tool.annotations.readOnlyHint).map(tool => tool.name), ['open_game', 'export_models', 'export_creatures', 'export_characters', 'export_textures', 'export_sounds', 'export_map_tiles', 'export_map_area', 'export_table']);
});

test('requests are answered', async () => {
	const [{ result }, ...others] = await request({ call: 'get_status' });
	assert.equal(result.export_directory, directory);
	assert.equal(others.length, 0);

	// messages can arrive in parts.
	assert.deepEqual(await request('{ "call": "search_models",', ' "params": { "query": "ü" } }\n'), [
		{ progress: { message: 'Waiting', current: 1, total: 2 } },
		{ result: { query: 'ü' } }
	]);
});

test('problems are reported', async () => {
	const get_error = async (...lines) => (await request(...lines)).at(-1).error;

	assert.equal((await get_error('{\n')).code, 'INVALID');
	assert.equal((await get_error('null\n')).code, 'INVALID');
	assert.equal((await get_error({ call: 1 })).code, 'INVALID');
	assert.equal((await get_error({ call: 'nothing' })).code, 'NOT_FOUND');
	assert.equal((await get_error({ call: 'get_status', params: [] })).code, 'INVALID');
	assert.equal((await get_error({ call: 'list_tables' })).code, 'NO_GAME');

	core.view.config.allowAssistants = false;
	assert.equal((await get_error({ call: 'get_status' })).code, 'DISABLED');
	core.view.config.allowAssistants = true;

	// far too long to be a request, so the connection is closed without an answer.
	const messages = await request('x'.repeat(2 * 1024 * 1024)).catch(() => []);
	assert.deepEqual(messages, []);
});

test('requests can be cancelled', async () => {
	const waiting = request({ call: 'search_models', params: { query: 'wait' }, id: 'a' });
	await wait_for(() => core.view.toast?.message === 'AI assistant: Waiting');

	assert.deepEqual(await request({ cancel: 'unknown' }), [{ result: {} }]);
	assert.equal(core.view.isBusy, 1);

	await request({ cancel: 'a' });
	assert.equal((await waiting).at(-1).result.is_cancelled, true);
	assert.equal(core.view.toast, null);

	// by the user, with the button that is shown for it.
	const cancelled = request({ call: 'search_models', params: { query: 'wait' } });
	await wait_for(() => core.view.toast);
	core.view.toast.options.Cancel();
	assert.equal((await cancelled).at(-1).result.is_cancelled, true);

	// by the program not being there any more.
	const connection = net.connect(address);
	connection.write(JSON.stringify({ call: 'search_models', params: { query: 'wait' } }) + '\n');
	await wait_for(() => core.view.isBusy > 0);
	connection.destroy();
	await wait_for(() => core.view.isBusy === 0);
});

describe('with the MCP server', { skip: MCP_PATH ? false : 'TEST_MCP_PATH is not set' }, () => {
	let child;
	let messages;

	const META = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };
	const write = message => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
	const read = async () => JSON.parse((await messages.next()).value);

	const call_tool = (id, name, args, meta) => write({ id, method: 'tools/call', params: { name, arguments: args, _meta: { ...META, ...meta } } });
	const get_content = ({ result }) => JSON.parse(result.content[0].text);

	before(() => {
		// it uses the application which is in the same directory.
		const file = path.join(directory, path.basename(MCP_PATH));
		fs.copyFileSync(MCP_PATH, file);
		child = spawn(file, { stdio: ['pipe', 'pipe', 'inherit'] });
		messages = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
	});

	after(async () => {
		child.stdin.end();
		const [code] = await once(child, 'close');
		assert.equal(code, 0);
	});

	test('tools are run by the application', async () => {
		call_tool(1, 'get_status');
		const response = await read();
		assert.equal(response.id, 1);
		assert.equal(response.result.isError, false);
		assert.equal(get_content(response).export_directory, directory);

		call_tool('b', 'search_models', { query: 'ü "quoted"\n' });
		assert.deepEqual(get_content(await read()), { query: 'ü "quoted"\n' });

		call_tool(2, 'describe_table', { table: 'Map' });
		const error = await read();
		assert.equal(error.result.isError, true);
		assert.equal(get_content(error).code, 'NO_GAME');
	});

	test('tools can report progress and be cancelled', async () => {
		call_tool(3, 'search_models', { query: 'wait' }, { progressToken: 'token' });
		assert.deepEqual((await read()).params, { progressToken: 'token', progress: 1, message: '1 / 2: Waiting' });

		// other requests do not have to wait.
		call_tool(4, 'get_status');
		assert.equal(get_content(await read()).is_busy, true);

		// there must not be a response to this.
		write({ method: 'notifications/cancelled', params: { requestId: 3 } });
		await wait_for(() => core.view.isBusy === 0);

		call_tool(5, 'get_status');
		assert.equal((await read()).id, 5);
	});
});
