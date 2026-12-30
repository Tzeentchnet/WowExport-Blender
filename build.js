/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>
	License: MIT

	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */
import fs from 'node:fs/promises';
import AdmZip from 'adm-zip';
import zlib from 'node:zlib';
import path from 'node:path';
import util from 'node:util';
import rcedit from 'rcedit';
import crypto from 'node:crypto';
import { is_zip_link, write_link_list } from './build/links.js';
import { log, log_color } from './build/log.js';
import { remove_plist_keys, set_plist_string } from './build/plist.js';
import { check_private_paths, get_cargo_args } from './build/private-paths.js';

const argv = process.argv.splice(2);

const CONFIG_FILE = './build.json';
const MANIFEST_FILE = './package.json';
const CARGO_DIR = './bin/cargo';

// What NW.js tells macOS about itself, which is not true for this application.
const MACOS_REMOVED_KEYS = [
	// has macOS block everything the application writes, including its own updates.
	'LSFileQuarantineEnabled',

	// these make it a web browser, and a viewer for images and documents.
	'ASWebAuthenticationSessionWebBrowserSupportCapabilities',
	'CFBundleDocumentTypes',
	'CFBundleURLTypes',
	'NSUserActivityTypes',
	'UTExportedTypeDeclarations',
	'UTImportedTypeDeclarations'
];

const log_colour_array = (arr, color = 'cyan') => arr.map(e => log_color(color, e.name || e)).join(', ');

function format_bytes(bytes) {
	if (bytes === 0)
		return '0b';
	
	const units = ['b', 'kb', 'mb', 'gb'];
	const i = Math.floor(Math.log(bytes) / Math.log(1024));
	
	// no more than gb
	const unit_index = Math.min(i, 3);
	
	// format with at most 2 decimal places and remove trailing zeros
	return (bytes / Math.pow(1024, unit_index)).toFixed(2)
		.replace(/\.0+$|(\.\d*[1-9])0+$/, '$1') + units[unit_index];
}

/**
 * Returns an array of all files recursively collected from a directory.
 * @param {string} dir Directory to recursively search.
 * @param {array} out Array to be populated with results (automatically created).
 */
const collectFiles = async (dir, out = []) => {
	const entries = await fs.opendir(dir);
	for await (const entry of entries) {
		const entryPath = path.join(dir, entry.name);
		if (entry.isDirectory())
			await collectFiles(entryPath, out);
		else
			out.push(entryPath);
	}

	return out;
};

/**
 * Apply placeholder replacements to a string value.
 * e.g: {{year}} -> placeholders.year
 * @param {string} value
 * @param {object} placeholders
 * @returns {string}
 */
const applyPlaceholders = (value, placeholders) => {
	if (typeof value === 'string') {
		return value.replace(/\{\{(\w+)\}\}/g, (match, placeholder) => {
			return placeholders[placeholder] ?? match;
		});
	}
	return value;
};

/**
 * Make sure that Rust can compile for a target, which is added with rustup if it is missing.
 * @param {string} target Name of the target, such as aarch64-apple-darwin.
 * @param {function} run Function to run a command with.
 */
const prepareRustTarget = async (target, run) => {
	// rustup is not needed for targets which are already there, so that Rust from Homebrew and others can be used.
	const result = Bun.spawnSync({ cmd: ['rustc', '--print', 'target-libdir', '--target', target] });
	if (result.exitCode === 0 && await fs.access(result.stdout.toString().trim()).then(() => true, () => false))
		return;

	if (!Bun.which('rustup'))
		throw new Error(`Rust does not include the target ${target}, install rustup (https://rustup.rs) to add it`);

	run('rustup', 'target', 'add', target);
};

/**
 * Compile one of the Rust applications in this repository (updater, installer, mcp).
 * @param {string} name Name of the application.
 * @param {object} config Options from the build config.
 * @param {string} dir Directory to write the application to.
 * @param {string} version Version of the application, also for the metadata of Windows binaries.
 */
const compileHelper = async (name, config, dir, version) => {
	const start = Date.now();
	const output = path.join(dir, config.out);
	log.info('Compiling %s application (*%s*)...', name, config.target);

	const run = (...cmd) => {
		const result = Bun.spawnSync({ cmd, stdio: ['inherit', 'inherit', 'inherit'], env: { ...process.env, APP_VERSION: version } });
		if (result.exitCode !== 0)
			throw new Error(`Compiling ${name} failed with code ${result.exitCode} (${cmd.join(' ')})`);
	};

	await prepareRustTarget(config.target, run);
	run('cargo', 'build', '--release', '--locked', '--package', name, '--target', config.target, '--target-dir', CARGO_DIR, ...get_cargo_args(config.target));

	await fs.mkdir(dir, { recursive: true });
	await fs.copyFile(path.join(CARGO_DIR, config.target, 'release', config.out), output);
	await fs.chmod(output, 0o755);
	await check_private_paths(output);

	if (config.rcedit) {
		const placeholders = { year: new Date().getFullYear() };
		const strings = Object.entries(config.rcedit['version-string']).map(([key, value]) => [key, applyPlaceholders(value, placeholders)]);

		await rcedit(output, {
			'file-version': version,
			'product-version': version,
			...config.rcedit,
			'version-string': Object.fromEntries(strings)
		});
	}

	// ad-hoc codesign binaries for macOS
	if (config.target.includes('darwin') && process.platform === 'darwin')
		run('codesign', '--force', '-s', '-', output);

	log.success('Compiled %s in *%ds* -> *%s*', name, (Date.now() - start) / 1000, output);
};

// Create a promisified version of zlib.deflate.
const deflateBuffer = util.promisify(zlib.deflate);

(async () => {
	const config = await Bun.file(CONFIG_FILE).json();
	const outDir = path.resolve(config.outputDirectory);
	const cacheDir = path.resolve(config.cacheDirectory);

	// Create base directories we use during the build.
	await fs.mkdir(outDir, { recursive: true });
	await fs.mkdir(cacheDir, { recursive: true });

	// Index builds from the build config.
	const builds = new Map();
	for (const build of config.builds)
		builds.set(build.name, build);

	// Check all provided CLI parameters for valid build names.
	const targetBuilds = [];
	if (argv.includes('*')) {
		// If * is present as a parameter, include all builds.
		targetBuilds.push(...builds.values());
	} else {
		for (const arg of argv) {
			const build = builds.get(arg.toLowerCase());
			if (build !== undefined)
				targetBuilds.push(build);
		}
	}

	// User has not selected any valid builds; display available and exit.
	if (targetBuilds.length === 0) {
		log.warn('You have not selected any builds.');
		log.info('Available builds: %s', log_colour_array(config.builds));
		return;
	}

	const allBuildsStart = Date.now();
	log.info('Selected builds: %s', log_colour_array(targetBuilds));

	let last_addon_arch = null;

	for (const build of targetBuilds) {
		const buildGUID = Bun.randomUUIDv7();

		log.info('Starting build *%s* [guid *%s*]...', build.name, buildGUID);
		const buildStart = Date.now();
		const buildDir = path.join(outDir, build.name);

		// build native addons for the target architecture (skip if already built for this arch)
		const target_arch = build.arch ?? process.arch;
		if (config.nativeAddonScript && last_addon_arch !== target_arch) {
			const addonScriptPath = path.resolve(config.nativeAddonScript);
			log.info('Building native addons for *%s* (*%s*)...', target_arch, addonScriptPath);

			const addonStart = Date.now();
			const addon_result = Bun.spawnSync({
				cmd: ['bun', addonScriptPath, `--arch=${target_arch}`],
				stdio: ['inherit', 'inherit', 'inherit']
			});

			if (addon_result.exitCode !== 0)
				throw new Error('Native addon build failed');

			last_addon_arch = target_arch;
			const addonElapsed = (Date.now() - addonStart) / 1000;
			log.success('Native addons built for *%s* in *%ds*', target_arch, addonElapsed);
		}

		// Wipe the build directory and then re-create it.
		await fs.rm(buildDir, { recursive: true, force: true });
		await fs.mkdir(buildDir, { recursive: true });

		const bundleArchive = util.format(build.bundle, config.webkitVersion);
		const bundlePath = path.join(cacheDir, bundleArchive);

		// Check if we already have a copy of this bundle in our cache directory.
		// If not, download it from the remote server and store it for re-use.
		await fs.access(bundlePath).catch(async () => {
			const bundleURL = util.format(config.webkitURL, config.webkitVersion, bundleArchive);
			log.info('Downloading *%s*...', bundleURL);

			const startTime = Date.now();
			const response = await fetch(bundleURL);
			if (!response.ok)
				throw new Error('Download failed: ' + response.statusText);

			const data = await response.arrayBuffer();
			await Bun.write(bundlePath, data);

			const elapsed = (Date.now() - startTime) / 1000;
			const bundleStats = await fs.stat(bundlePath);
			log.success('Download complete! *%s* in *%ds* (*%s/s*)', format_bytes(bundleStats.size), elapsed, format_bytes(bundleStats.size / elapsed));
		});

		// This function allows us to filter out files from the framework
		// bundle that we don't want included in our final output.
		const extractFilter = (entry) => {
			// Whitelist takes priority over blacklist.
			for (const check of build.filter.whitelist) {
				if (entry.match(check))
					return true;
			}

			for (const check of build.filter.blacklist) {
				if (entry.match(check))
					return false;
			}

			// Default to inclusion.
			return true;
		};

		const extractStart = Date.now();
		let extractCount = 0;
		let filterCount = 0;
		log.info('Extracting files from *%s*...', bundleArchive);

		const bundleType = build.bundleType.toUpperCase();
		if (bundleType === 'ZIP') { // 0x04034b50
			const zip = new AdmZip(bundlePath);
			const zipEntries = zip.getEntries();

			const bundleName = path.basename(bundleArchive, '.zip');
			for (const entry of zipEntries) {
				const entryName = entry.entryName;
				if (extractFilter(entryName)) {
					const entryPath = entryName.substring(bundleName.length);
					const entryDir = path.join(buildDir, path.dirname(entryPath));
	
					await fs.mkdir(entryDir, { recursive: true });

					// macOS does not accept the signature of an application if these are files.
					if (is_zip_link(entry))
						await fs.symlink(entry.getData().toString(), path.join(buildDir, entryPath));
					else
						zip.extractEntryTo(entry, entryDir, false, true, true);

					extractCount++;
				} else {
					filterCount++;
				}
			}
		} else if (bundleType === 'GZ') { // 0x8B1F
			const list_result = Bun.spawnSync({ cmd: ['tar', '-tf', bundlePath] });
			if (list_result.exitCode !== 0)
				throw new Error(`Failed to list archive contents: ${list_result.stderr?.toString() || 'Unknown error'}`);
			
			const all_files = list_result.stdout?.toString().split('\n').filter(line => line.trim() && !line.endsWith('/')) || [];
			const files_to_extract = [];
			
			for (const file of all_files) {
				if (extractFilter(file)) {
					const stripped_path = file.split('/').slice(1).join('/');
					if (stripped_path) {
						files_to_extract.push(file);
						extractCount++;
					}
				} else {
					filterCount++;
				}
			}
			
			if (files_to_extract.length > 0) {
				const extract_args = [
					'-xf', bundlePath,
					'-C', buildDir,
					'--strip-components=1',
					...files_to_extract
				];
				
				const extract_res = Bun.spawnSync({ cmd: ['tar', ...extract_args] });
				if (extract_res.exitCode !== 0)
					throw new Error(`Extraction failed: ${extract_res.stderr?.toString() || 'Unknown error'}`);
			}
		} else {
			// Developer didn't config a build properly.
			throw new Error('Unexpected bundle type: ' + bundleType);
		}

		const extractElapsed = (Date.now() - extractStart) / 1000;
		log.success('Extracted *%d* files (*%d* filtered) in *%ds*', extractCount, filterCount, extractElapsed);

		// Remove debug symbols from libraries which are distributed with them.
		if (build.strip) {
			if (process.platform === 'linux') {
				const strip_res = Bun.spawnSync({ cmd: ['strip', '--strip-unneeded', ...build.strip.map(e => path.join(buildDir, e))] });
				if (strip_res.exitCode !== 0)
					throw new Error(`Failed to strip debug symbols: ${strip_res.stderr?.toString() || 'Unknown error'}`);

				log.success('Stripped debug symbols from *%d* files', build.strip.length);
			} else {
				log.warn('Debug symbols can only be stripped on Linux, this build will be larger');
			}
		}

		log.info('Remapping files and merging additional sources...');
		const mappings = [];

		// File remappings: Source -and- target are relative to build directory.
		const remaps = Object.entries(build.remap || {});
		if (remaps.length > 0) {
			for (const [origName, target] of remaps)
				mappings.push({ source: path.join(buildDir, origName), target });
		}

		// Additional source merges: Source is relative to cwd, target relative to build directory.
		const include = Object.entries(build.include || {});
		if (include.length > 0) {
			for (const [source, target] of include) {
				// Check if source ends with /* for recursive directory copy
				if (source.endsWith('/*')) {
					const sourceDir = path.resolve(source.slice(0, -2));
					const targetBase = target.endsWith('/*') ? target.slice(0, -2) : target;
					mappings.push({ source: sourceDir, target: targetBase, clone: true, recursive: true });
				} else {
					mappings.push({ source: path.resolve(source), target, clone: true });
				}
			}
		}

		for (const map of mappings) {
			if (map.recursive) {
				// Recursively copy directory contents
				const targetPath = path.join(buildDir, map.target);
				log.info('*%s/* -> *%s/* (recursive)', map.source, targetPath);

				await fs.mkdir(targetPath, { recursive: true });
				const files = await collectFiles(map.source);

				for (const file of files) {
					const relativePath = path.relative(map.source, file);
					const destPath = path.join(targetPath, relativePath);
					await fs.mkdir(path.dirname(destPath), { recursive: true });
					await fs.copyFile(file, destPath);
				}
			} else {
				const targetPath = path.join(buildDir, map.target);
				log.info('*%s* -> *%s*', map.source, targetPath);

				// In the event that we specify a deeper path that does not
				// exist, make sure we create missing directories first.
				await fs.mkdir(path.dirname(targetPath), { recursive: true });
				const func = map.clone ? fs.copyFile : fs.rename;
				await func(map.source, targetPath);

				if (build.updateBundle && targetPath.endsWith('.node'))
					await check_private_paths(targetPath);
			}
		}

		// macOS app bundle rebranding: rename binaries, update Info.plist files
		if (build.macos) {
			const macos_app_name = build.macos.appName;
			const macos_bundle_id = build.macos.bundleIdentifier;
			const appDir = path.join(buildDir, macos_app_name + '.app');

			log.info('Rebranding macOS app bundle (*%s*)...', macos_app_name);

			const rebrand_plist = async (plist_path, strings = {}) => {
				let content = await fs.readFile(plist_path, 'utf8');

				for (const key of ['CFBundleDisplayName', 'CFBundleExecutable', 'CFBundleName']) {
					const regex = new RegExp(`(<key>${key}</key>\\s*<string>)nwjs([^<]*</string>)`);
					content = content.replace(regex, `$1${macos_app_name}$2`);
				}

				content = content.replace(/io\.nwjs\.nwjs/g, macos_bundle_id);
				content = remove_plist_keys(content, MACOS_REMOVED_KEYS);

				for (const [key, value] of Object.entries(strings))
					content = set_plist_string(content, key, value);

				await fs.writeFile(plist_path, content, 'utf8');
			};

			// rename main binary
			await fs.rename(
				path.join(appDir, 'Contents', 'MacOS', 'nwjs'),
				path.join(appDir, 'Contents', 'MacOS', macos_app_name)
			);

			// update main Info.plist
			const { version } = JSON.parse(await fs.readFile(MANIFEST_FILE));
			await rebrand_plist(path.join(appDir, 'Contents', 'Info.plist'), { CFBundleShortVersionString: version, CFBundleVersion: version });
			log.success('Rebranded main app bundle');

			// update localized strings
			try {
				const strings_path = path.join(appDir, 'Contents', 'Resources', 'en.lproj', 'InfoPlist.strings');
				let strings = await fs.readFile(strings_path, 'utf8');
				strings = strings.replace(/nwjs/g, macos_app_name);
				strings = strings.replace(/(CFBundleGetInfoString = "\S+ )[\d.]+/, (match, start) => start + version);
				await fs.writeFile(strings_path, strings, 'utf8');
				log.success('Updated InfoPlist.strings');
			} catch {
				// localization file may not exist in all nwjs versions
			}

			// find framework version directory for helper/framework plist updates
			const versions_dir = path.join(appDir, 'Contents', 'Frameworks', 'nwjs Framework.framework', 'Versions');
			const versions = await fs.readdir(versions_dir);
			const version_name = versions.find(v => v !== 'Current');

			if (version_name) {
				const version_dir = path.join(versions_dir, version_name);

				// update framework Info.plist
				try {
					await rebrand_plist(path.join(version_dir, 'Resources', 'Info.plist'));
					log.success('Updated framework Info.plist');
				} catch {
					// framework plist may not exist
				}

				// rename and rebrand helper apps
				const helpers_dir = path.join(version_dir, 'Helpers');
				const helper_suffixes = ['', ' (GPU)', ' (Renderer)', ' (Plugin)', ' (Alerts)'];

				for (const suffix of helper_suffixes) {
					const old_name = 'nwjs Helper' + suffix;
					const new_name = macos_app_name + ' Helper' + suffix;
					const old_app_path = path.join(helpers_dir, old_name + '.app');

					try {
						await fs.access(old_app_path);
					} catch {
						continue;
					}

					await rebrand_plist(path.join(old_app_path, 'Contents', 'Info.plist'));

					await fs.rename(
						path.join(old_app_path, 'Contents', 'MacOS', old_name),
						path.join(old_app_path, 'Contents', 'MacOS', new_name)
					);

					await fs.rename(old_app_path, path.join(helpers_dir, new_name + '.app'));
					log.success('Rebranded helper: *%s*', new_name);
				}
			}
		}

		// Clone or link sources (depending on build-specific flag).
		const sourceType = build.sourceMethod.toUpperCase();
		const sourceDirectory = path.resolve(config.sourceDirectory);
		const sourceTarget = path.resolve(path.join(buildDir, build.sourceTarget));

		const isBundle = sourceType === 'BUNDLE';
		if (sourceType === 'LINK') {
			// Create a symlink for the source directory.
			await fs.symlink(sourceDirectory, sourceTarget, 'junction');
			log.success('Created source link *%s* <-> *%s*', sourceTarget, sourceDirectory);
		} else if (isBundle) {
			// Bundle everything together, packaged for production release.
			const bundleConfig = build.bundleConfig;
			const jsEntry = path.join(sourceDirectory, bundleConfig.jsEntry);
			log.info('Bundling sources (entry: *%s*)...', jsEntry);

			// Make sure the source directory exists.
			await fs.mkdir(sourceTarget, { recursive: true });

			const out_build = await Bun.build({
				entrypoints: [jsEntry],
				outdir: sourceTarget,
				target: 'node',
				format: 'cjs',
				minify: { whitespace: true, syntax: true }, // names are kept, for readable errors.
				define: {
					'process.env.BUILD_RELEASE': '"true"',

					// modules would otherwise look for their files where they are on this computer.
					'__dirname': 'nw.__dirname'
				}
			});

			for (const output of out_build.outputs) {
				await check_private_paths(output.path);
				log.success('Created bundle *%s*', output.hash);
			}
		}

		if (sourceType === 'CLONE' || isBundle) {
			const filterExt = isBundle ? build.bundleConfig.filterExt || [] : [];
			const exclude = (isBundle ? build.bundleConfig.exclude || [] : []).map(e => path.join(sourceDirectory, e));

			// Clone all of the sources files to the build output.
			log.info('Cloning sources *%s* -> *%s*...', sourceDirectory, sourceTarget);
			const cloneStart = Date.now();

			await fs.mkdir(sourceTarget, { recursive: true });
			const files = await collectFiles(sourceDirectory);
			for (const file of files) {
				if (filterExt.some(e => file.endsWith(e)) || exclude.includes(file))
					continue;

				const targetPath = path.join(sourceTarget, path.relative(sourceDirectory, file));
				await fs.mkdir(path.dirname(targetPath), { recursive: true });
				await fs.copyFile(file, targetPath);
			}

			const cloneElapsed = (Date.now() - cloneStart) / 1000;
			log.success('Cloned *%d* source files in *%ds*', files.length, cloneElapsed);
		}

		// Grab the contents of the project manifest file.
		const meta = JSON.parse(await fs.readFile(MANIFEST_FILE));

		// Set resource strings for the Windows binary.
		if (build.rcedit) {
			const rcConfig = Object.assign({
				'file-version': meta.version,
				'product-version': meta.version
			}, build.rcedit);

			const placeholders = { year: new Date().getFullYear() };

			if (rcConfig['version-string']) {
				for (const [key, value] of Object.entries(rcConfig['version-string']))
					rcConfig['version-string'][key] = applyPlaceholders(value, placeholders);
			}

			log.info('Writing resource strings on binary...');
			await rcedit(path.join(buildDir, rcConfig.binary), rcConfig);
		}

		// Compile updater application.
		if (build.updater)
			await compileHelper('updater', build.updater, buildDir, meta.version);

		// Compile MCP server, which AI assistants use the application with.
		if (build.mcp)
			await compileHelper('mcp', build.mcp, buildDir, meta.version);

		// Compile installer application (output to separate directory for publish).
		if (build.installer)
			await compileHelper('installer', build.installer, path.join(outDir, build.name + '-installer'), meta.version);

		// Build a manifest (package.json) file for the build.
		const manifest = {};

		// Apply manifest properties inherited from this scripts manifest.
		for (const inherit of config.manifestInherit || [])
			manifest[inherit] = meta[inherit];

		// Apply manifest properties defined in the config.
		Object.assign(manifest, config.manifest);

		// Apply build specific meta data to the manifest.
		Object.assign(manifest, { flavour: build.name, updateName: build.updateBundle?.name, guid: buildGUID });

		const manifestPath = path.resolve(path.join(buildDir, build.manifestTarget));
		await fs.writeFile(manifestPath, JSON.stringify(manifest, null, '\t'));
		log.success('Manifest file written to *%s*', manifestPath);

		// ad-hoc codesign macOS app bundle after all modifications are finalized
		if (build.macos && process.platform === 'darwin') {
			const app_path = path.join(buildDir, build.macos.appName + '.app');
			log.info('Ad-hoc codesigning app bundle (*%s*)...', app_path);
			const sign_result = Bun.spawnSync({ cmd: ['codesign', '--force', '--deep', '-s', '-', app_path], stdio: ['inherit', 'inherit', 'inherit'] });
			if (sign_result.exitCode !== 0)
				throw new Error('Codesigning app bundle failed');

			const verify_result = Bun.spawnSync({ cmd: ['codesign', '--verify', '--deep', '--strict', app_path], stdio: ['inherit', 'inherit', 'inherit'] });
			if (verify_result.exitCode !== 0)
				throw new Error('Signature of the app bundle is not valid');

			log.success('App bundle codesigned');
		}

		// Create update bundle and manifest.
		if (build.updateBundle) {
			log.info('Building update package...');

			// List all files (including the list itself), so that files which are removed from
			// later versions can be deleted by the updater and installer.
			const fileList = path.join(buildDir, 'files.txt');
			await fs.writeFile(fileList, '');

			const links = await write_link_list(buildDir, await collectFiles(buildDir));
			const contents = {};
			const bundleOut = path.join(buildDir, build.updateBundle.bundle);
			const files = await collectFiles(buildDir);
			await fs.writeFile(fileList, files.map(e => path.relative(buildDir, e).replace(/\\/g, '/') + '\n').join(''));

			let entryCount = 0;
			let totalSize = 0;
			let compSize = 0;

			for (const file of files) {
				if (links.has(file))
					continue;

				const relative = path.relative(buildDir, file).replace(/\\/g, '/');
				const permissions = (await fs.stat(file)).mode & 0o7777;

				const data = await fs.readFile(file);
				const hash = crypto.createHash('sha256');
				hash.update(data);

				const comp = await deflateBuffer(data);
				await fs.appendFile(bundleOut, comp);

				contents[relative] = { 
					hash: hash.digest('hex'),
					permissions: permissions,
					size: data.byteLength,
					compSize: comp.byteLength,
					ofs: compSize 
				};
				
				totalSize += data.byteLength;
				compSize += comp.byteLength;

				entryCount++;
			}

			// files are read from the bundle by offset, so it is unusable if anything else was written to it.
			const bundleSize = (await fs.stat(bundleOut)).size;
			if (bundleSize !== compSize)
				throw new Error(`Update package is ${bundleSize} bytes, expected ${compSize}`);

			const manifestData = { contents, guid: buildGUID, version: meta.version };
			const manifestOut = path.join(buildDir, build.updateBundle.manifest);
			await fs.writeFile(manifestOut, JSON.stringify(manifestData, null, '\t'), 'utf8');
			log.info('Update package built (*%s* (*%s* deflated) in *%d* files)', format_bytes(totalSize), format_bytes(compSize), entryCount);
		}

		const buildElapsed = (Date.now() - buildStart) / 1000;
		log.success('Build *%s* completed in *%ds*', build.name, buildElapsed);
	}

	const allBuildsElapsed = (Date.now() - allBuildsStart) / 1000;
	log.success('*%d* builds completed in *%ds*!', targetBuilds.length, allBuildsElapsed);
})().catch(e => {
	log.error('An unexpected error has halted the build:');
	log.error(e);
	process.exit(1);
});