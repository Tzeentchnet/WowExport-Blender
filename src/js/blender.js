/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const path = require('path');
const os = require('os');
const fsp = require('fs').promises;
const { execFile } = require('child_process');
const AdmZip = require('adm-zip');

const constants = require('./constants');
const core = require('./core');
const generics = require('./generics');
const log = require('./log');

const PATTERN_VERSION = /(\d+)\.(\d+)(?:\.(\d+))?/;
const PATTERN_BLENDER_OUTPUT = /^Blender (\d+\.\d+(?:\.\d+)?)/m;
const PATTERN_MANIFEST_VERSION = /^version\s*=\s*"([^"]+)"/m;
const PATTERN_REG_VALUE = /REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/gm;

const PATTERN_VERIFY_OUTPUT = /^wow_export enabled: (\d+\.\d+\.\d+)/m;

// prints the version of our extension if it is enabled.
const VERIFY_SCRIPT = `
import bpy, os, tomllib
name = 'bl_ext.user_default.wow_export'
if name in bpy.context.preferences.addons:
    module = __import__(name, fromlist=['register'])
    with open(os.path.join(os.path.dirname(module.__file__), 'blender_manifest.toml'), 'rb') as fp:
        print('wow_export enabled:', tomllib.load(fp)['version'], flush=True)
`;

const REG_UNINSTALL = 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall';

/**
 * The version of Blender which exports use, as searching for it takes a while.
 * @type {{ install: object, directory: string|undefined, modified: number }|null}
 */
let remembered = null;

/**
 * Parse a version into numeric components.
 * @param {string} str
 * @returns {number[]|null}
 */
const parse_version = (str) => {
	const match = str.match(PATTERN_VERSION);
	return match ? [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)] : null;
};

/**
 * Compare two versions returned by parse_version().
 * @param {number[]} a
 * @param {number[]} b
 * @returns {number} negative if a is older than b, positive if newer.
 */
const compare_versions = (a, b) => {
	return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
};

/**
 * Run an executable and collect everything it prints.
 * @param {string} file
 * @param {string[]} args
 * @param {number} timeout
 * @returns {Promise<{ ok: boolean, output: string }>}
 */
const run = (file, args, timeout) => {
	return new Promise(resolve => {
		execFile(file, args, { timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
			resolve({ ok: !error, output: [stdout, stderr, error && typeof error.code !== 'number' ? error.message : ''].join('\n').trim() });
		});
	});
};

/**
 * Locate the Blender executable inside of a directory.
 * @param {string} dir
 * @returns {string[]} possible locations.
 */
const get_executable_paths = (dir) => {
	if (process.platform === 'win32')
		return [path.join(dir, 'blender.exe')];

	if (process.platform === 'darwin') {
		const binary = path.join('Contents', 'MacOS', 'Blender');
		return [path.join(dir, binary), path.join(dir, 'Blender.app', binary)];
	}

	return [path.join(dir, 'blender')];
};

/**
 * Get the sub-directories of a directory, empty if it cannot be read.
 * @param {string} dir
 * @returns {Promise<string[]>}
 */
const get_sub_directories = async (dir) => {
	try {
		const entries = await fsp.readdir(dir, { withFileTypes: true });
		return entries.filter(entry => entry.isDirectory()).map(entry => path.join(dir, entry.name));
	} catch {
		return [];
	}
};

/**
 * Get when a file was last changed.
 * @param {string} file
 * @returns {Promise<number|null>} null if it does not exist.
 */
const get_modified_time = async (file) => {
	try {
		return (await fsp.stat(file)).mtimeMs;
	} catch {
		return null;
	}
};

const get_registry_values = async (...args) => {
	const { ok, output } = await run('reg', ['query', ...args], 5000);
	return ok ? Array.from(output.matchAll(PATTERN_REG_VALUE), match => match[1]) : [];
};

/**
 * Get directories which could contain Blender on Windows.
 * @returns {Promise<string[]>}
 */
const get_windows_directories = async () => {
	const program_files = [process.env.ProgramW6432, process.env.ProgramFiles].filter(Boolean);

	const [machine, user, association, ...defaults] = await Promise.all([
		// covers the installer and Steam, regardless of where they put it.
		get_registry_values('HKLM\\' + REG_UNINSTALL, '/s', '/v', 'InstallLocation'),
		get_registry_values('HKCU\\' + REG_UNINSTALL, '/s', '/v', 'InstallLocation'),
		get_registry_values('HKCR\\.blend', '/ve'),
		...program_files.map(dir => get_sub_directories(path.join(dir, 'Blender Foundation')))
	]);

	const dirs = [...machine, ...user, ...defaults.flat()];

	// covers portable copies which are registered to open .blend files.
	if (association.length > 0) {
		const [command] = await get_registry_values('HKCR\\' + association[0] + '\\shell\\open\\command', '/ve');
		const match = command?.match(/^"([^"]+)"/);
		if (match)
			dirs.push(path.dirname(match[1]));
	}

	return dirs;
};

/**
 * Get paths at which a Blender executable could be found.
 * @returns {Promise<string[]>}
 */
const get_candidates = async () => {
	const home = os.homedir();
	const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
	const files = [];

	if (process.platform === 'win32') {
		dirs.push(...await get_windows_directories());
	} else if (process.platform === 'darwin') {
		for (const root of ['/Applications', path.join(home, 'Applications')]) {
			const apps = await get_sub_directories(root);
			dirs.push(...apps.filter(dir => path.basename(dir).toLowerCase().startsWith('blender')));
		}

		dirs.push(path.join(home, 'Library/Application Support/Steam/steamapps/common/Blender'));
	} else {
		dirs.push('/usr/bin', '/usr/local/bin', '/snap/bin');
		dirs.push(path.join(home, '.steam/steam/steamapps/common/Blender'));

		// flatpak wrappers accept the same arguments as Blender itself.
		files.push('/var/lib/flatpak/exports/bin/org.blender.Blender');
		files.push(path.join(home, '.local/share/flatpak/exports/bin/org.blender.Blender'));
	}

	files.push(...dirs.flatMap(get_executable_paths));

	return files;
};

/**
 * Get the version of a Blender executable.
 * @param {string} executable
 * @returns {Promise<{ executable: string, version: number[], name: string }|null>}
 */
const probe_executable = async (executable) => {
	const { output } = await run(executable, ['--version'], 30000);
	const match = output.match(PATTERN_BLENDER_OUTPUT);

	if (!match) {
		log.write('Ignoring %s, it did not report a Blender version', executable);
		return null;
	}

	return { executable, version: parse_version(match[1]), name: 'Blender ' + match[1] };
};

/**
 * Find Blender installations, newest first. If the user has configured
 * a Blender directory, it is placed ahead of anything which was detected.
 * @returns {Promise<{ executable: string, version: number[], name: string, is_configured: boolean }[]>}
 */
const find_installations = async () => {
	const probe_all = async (files) => {
		const found = new Set();
		for (const file of files) {
			try {
				// resolves links so that each installation is only listed once. snap and
				// flatpak launchers are links to a shared binary, so keep the link itself.
				const real = await fsp.realpath(file);
				found.add(/snap|flatpak/.test(real) ? file : real);
			} catch {
				// does not exist.
			}
		}

		const installs = await Promise.all(Array.from(found, probe_executable));
		return installs.filter(Boolean).sort((a, b) => compare_versions(b.version, a.version));
	};

	const custom_dir = core.view.config.blenderDirectory?.trim();
	const custom = custom_dir ? await probe_all(get_executable_paths(custom_dir)) : [];
	if (custom_dir && custom.length === 0)
		log.write('No Blender executable in the configured directory: %s', custom_dir);

	const detected = await probe_all(await get_candidates());
	const installs = [
		...custom.map(e => ({ ...e, is_configured: true })),
		...detected.filter(e => !custom.some(c => c.executable === e.executable)).map(e => ({ ...e, is_configured: false }))
	];

	log.write('Found Blender installations: %s', installs.map(e => e.name + ' (' + e.executable + ')').join(', ') || 'None');
	return installs;
};

/**
 * Find Blender installations which are supported by our extension.
 * @returns {Promise<{ executable: string, version: number[], name: string }[]>}
 */
const find_supported_installations = async () => {
	const min_version = parse_version(constants.BLENDER.EXTENSION_MIN_VER);
	const directory = core.view.config.blenderDirectory;
	const installs = (await find_installations()).filter(e => compare_versions(e.version, min_version) >= 0);

	// if there is none in the configured directory, keep looking, as it could still be added.
	const [install] = installs;
	const can_remember = install !== undefined && (install.is_configured || !directory?.trim());
	remembered = can_remember ? { install, directory, modified: await get_modified_time(install.executable) } : null;

	return installs;
};

/**
 * Get the Blender installation to export with. It is only searched for if this has not been
 * done before, or if it was changed, removed or another one was configured since then.
 * @returns {Promise<{ executable: string, version: number[], name: string }|null>}
 */
const get_export_installation = async () => {
	if (remembered !== null && remembered.directory === core.view.config.blenderDirectory) {
		const modified = await get_modified_time(remembered.install.executable);
		if (modified !== null && modified === remembered.modified)
			return remembered.install;
	}

	const [install] = await find_supported_installations();
	return install ?? null;
};

/**
 * Search for Blender again on the next export.
 */
const forget_export_installation = () => {
	remembered = null;
};

/**
 * Check if a Blender installation has been started before. Installing an extension creates
 * preferences, after which Blender no longer offers to import those of the previous version.
 * @param {{ executable: string, version: number[] }} install
 * @returns {Promise<boolean>}
 */
const has_been_started = async (install) => {
	const release = install.version[0] + '.' + install.version[1];
	const profile = path.join(constants.BLENDER.DIR, release);

	if (await generics.fileExists(profile))
		return true;

	// portable and sandboxed copies, or a custom location, keep their preferences elsewhere.
	return !!process.env.BLENDER_USER_RESOURCES
		|| /snap|flatpak/.test(install.executable)
		|| await generics.fileExists(path.join(path.dirname(install.executable), 'portable'));
};

/**
 * Package our extension so that Blender can install it.
 * @returns {Promise<string>} path of the archive.
 */
const package_extension = async () => {
	const zip = new AdmZip();
	const entries = await fsp.readdir(constants.BLENDER.EXTENSION_LOCAL_DIR, { withFileTypes: true });

	for (const entry of entries) {
		if (entry.isFile())
			zip.addFile(entry.name, await fsp.readFile(path.join(constants.BLENDER.EXTENSION_LOCAL_DIR, entry.name)));
	}

	await fsp.writeFile(constants.BLENDER.EXTENSION_ARCHIVE, zip.toBuffer());
	return constants.BLENDER.EXTENSION_ARCHIVE;
};

/**
 * Get the version from an extension manifest.
 * @param {string} dir - Directory of the extension.
 * @returns {Promise<number[]|null>} null if there is no valid extension.
 */
const get_extension_version = async (dir) => {
	try {
		const manifest = await fsp.readFile(path.join(dir, constants.BLENDER.EXTENSION_MANIFEST), 'utf8');
		const match = manifest.match(PATTERN_MANIFEST_VERSION);
		return match ? parse_version(match[1]) : null;
	} catch {
		return null;
	}
};

/**
 * Install (or update) and enable our extension using Blender itself.
 * @param {{ executable: string, name: string }} install
 * @param {string} archive
 * @returns {Promise<boolean>}
 */
const install_extension = async (install, archive) => {
	log.write('Installing extension for %s (%s)', install.name, install.executable);

	const args = ['--background', '--command', 'extension', 'install-file', '--repo', 'user_default', '--enable', archive];
	const { output } = await run(install.executable, args, 120000);
	log.write('%s: %s', install.name, output);

	// Blender exits without an error even if it failed, so ask what is enabled now.
	const verify = await run(install.executable, ['--background', '--python-expr', VERIFY_SCRIPT], 120000);
	const match = verify.output.match(PATTERN_VERIFY_OUTPUT);
	const expected = await get_extension_version(constants.BLENDER.EXTENSION_LOCAL_DIR);

	log.write('%s: enabled extension version is %s (expected %s)', install.name, match?.[1] ?? 'unknown', expected?.join('.'));
	return match !== null && expected !== null && compare_versions(parse_version(match[1]), expected) === 0;
};

module.exports = {
	parse_version,
	compare_versions,
	find_installations,
	find_supported_installations,
	get_export_installation,
	forget_export_installation,
	has_been_started,
	package_extension,
	install_extension,
	get_extension_version
};
