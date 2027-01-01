/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const { execFile } = require('child_process');

// how often to ask macOS if the app is hidden, in milliseconds. this only takes about 3 ms.
const HIDDEN_CHECK_INTERVAL = 1000;

// NW.js runs this code in a child process of the application. there is no output if it is not hidden.
const is_app_hidden = () => new Promise(resolve => {
	const args = ['find', 'pid=' + process.ppid, 'hidden=true'];
	execFile('/usr/bin/lsappinfo', args, { timeout: HIDDEN_CHECK_INTERVAL }, (error, output) => resolve(!error && output.trim().length > 0));
});

/**
 * Find out when nobody can see the window, as it is minimized or the app is hidden (Cmd+H on macOS).
 *
 * NW.js has no event for hidden apps. The page always counts as visible because of --disable-raf-throttling,
 * which exports need to continue in the background.
 * @param {object} win - Window of NW.js
 * @param {function(boolean): void} on_change - May also be called with the same value again
 * @param {?function(): Promise<boolean>} [get_hidden] - Not needed for systems which can't hide apps
 */
const watch_window = (win, on_change, get_hidden = process.platform === 'darwin' ? is_app_hidden : null) => {
	let is_minimized = false;
	let is_hidden = false;
	let timer = null;

	const update = () => on_change(is_minimized || is_hidden);

	const stop_checking = () => {
		clearInterval(timer);
		timer = null;
	};

	// also while it is hidden, as it can be shown again without getting the focus.
	const start_checking = () => {
		stop_checking();

		const current = timer = setInterval(async () => {
			const value = await get_hidden();

			// the answer may be outdated if the window got the focus in the meantime.
			if (timer !== current || value === is_hidden)
				return;

			is_hidden = value;
			update();
		}, HIDDEN_CHECK_INTERVAL);
	};

	const show = () => {
		is_minimized = false;
		update();
	};

	win.on('minimize', () => {
		is_minimized = true;
		update();
	});

	win.on('restore', show);
	win.on('maximize', show);

	// systems differ in what they report when a window is opened again, but not in that it gets the focus.
	win.on('focus', () => {
		stop_checking();
		is_hidden = false;
		show();
	});

	// the app loses the focus when it is hidden, or already did if this is done from another one.
	// NW.js leaves out its own event for this if the window already had the focus before now.
	if (get_hidden) {
		win.window.addEventListener('blur', start_checking);

		if (!win.window.document.hasFocus())
			start_checking();
	}
};

module.exports = watch_window;
