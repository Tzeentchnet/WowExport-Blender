/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { require_source } = require('./headless');

const watch_window = require_source('window-state');

test('nothing is drawn while the window is minimized', () => {
	const win = new EventEmitter();
	let is_out_of_sight = false;
	watch_window(win, value => is_out_of_sight = value, null);

	for (const event of ['restore', 'maximize', 'focus']) {
		win.emit('minimize');
		assert.equal(is_out_of_sight, true);

		win.emit(event);
		assert.equal(is_out_of_sight, false, event);
	}

});

// the page always reports that it lost the focus, but NW.js does not.
const get_window = has_focus => Object.assign(new EventEmitter(), {
	window: Object.assign(new EventTarget(), { document: { hasFocus: () => has_focus } })
});

test('nothing is drawn if the app is hidden before it was ever used', async (context) => {
	context.mock.timers.enable({ apis: ['setInterval'] });

	let is_out_of_sight = false;
	watch_window(get_window(false), value => is_out_of_sight = value, async () => true);

	context.mock.timers.tick(1000);
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(is_out_of_sight, true);
});

test('nothing is drawn while the app is hidden on macOS', async (context) => {
	context.mock.timers.enable({ apis: ['setInterval'] });

	const win = get_window(true);
	const lose_focus = () => win.window.dispatchEvent(new Event('blur'));

	let is_out_of_sight = false;
	let is_hidden = false;
	let checks = 0;
	let answer = null;

	watch_window(win, value => is_out_of_sight = value, () => {
		checks++;
		return answer ?? Promise.resolve(is_hidden);
	});

	const wait = async () => {
		context.mock.timers.tick(1000);
		await new Promise(resolve => setImmediate(resolve));
		return is_out_of_sight;
	};

	// it is not asked for while the app is in use.
	await wait();
	assert.equal(checks, 0);

	lose_focus();
	assert.equal(await wait(), false);

	// both can happen from another app, which this one is not told about.
	is_hidden = true;
	assert.equal(await wait(), true);
	is_hidden = false;
	assert.equal(await wait(), false);

	is_hidden = true;
	assert.equal(await wait(), true);
	win.emit('focus');
	assert.equal(is_out_of_sight, false);

	checks = 0;
	await wait();
	assert.equal(checks, 0);

	// an answer from before the window was opened again
	let resolve_answer;
	answer = new Promise(resolve => resolve_answer = resolve);
	lose_focus();
	await wait();
	win.emit('focus');
	resolve_answer(true);
	assert.equal(await wait(), false);

	// a minimized window is not visible either way.
	answer = null;
	is_hidden = false;
	lose_focus();
	win.emit('minimize');
	assert.equal(await wait(), true);
});
