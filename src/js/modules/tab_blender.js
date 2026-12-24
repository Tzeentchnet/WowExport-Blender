/*!
	Part of wow.export (https://github.com/Kruithne/wow.export), License: MIT
	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */
const path = require('path');
const util = require('util');
const fsp = require('fs').promises;

const constants = require('../constants');
const generics = require('../generics');
const core = require('../core');
const log = require('../log');
const blender = require('../blender');

const PATTERN_ADDON_VER = /'version': \((\d+), (\d+), (\d+)\),/;
const PATTERN_BLENDER_VER = /^\d+\.\d+\w?$/;

const parse_manifest_version = async (file) => {
	try {
		const data = await fsp.readFile(file, 'utf8');
		const match = data.match(PATTERN_ADDON_VER);

		if (match)
			return util.format('%d.%d.%d', match[1], match[2], match[3]);

		return { error: 'version_pattern_mismatch' };
	} catch (err) {
		if (err.code === 'ENOENT')
			return { error: 'file_not_found' };

		return { error: 'read_error', message: err.message };
	}
};

const get_blender_installations = async () => {
	const installs = [];

	try {
		const entries = await fsp.readdir(constants.BLENDER.DIR, { withFileTypes: true });

		for (const entry of entries) {
			if (!entry.isDirectory())
				continue;

			if (!entry.name.match(PATTERN_BLENDER_VER)) {
				log.write('Skipping invalid Blender installation dir: %s', entry.name);
				continue;
			}

			installs.push(entry.name);
		}
	} catch {
		// no blender installation or cannot access
	}

	return installs;
};

const is_supported = (version) => {
	return blender.compare_versions(blender.parse_version(version), blender.parse_version(constants.BLENDER.MIN_VER)) >= 0;
};

const prompt_update = (message) => {
	log.write('Prompting user for Blender add-on update...');
	core.setToast('info', message, {
		'Install': () => require('../modules').setActive('tab_blender'),
		'Maybe Later': () => false
	}, -1, false);
};

module.exports = {
	register() {
		this.registerContextMenuOption('Install Blender Add-on', '../images/blender.png');
	},

	template: `
		<div id="blender-info">
			<div class="blender-info-header">
				<h1>Installing the wow.export Extension for Blender 5.0+</h1>
				<p>Import models, characters, buildings and map tiles with a single click, or by dropping them into Blender. Materials are recreated from the original shaders, animations become Actions, and map tiles are complete with all WMOs and doodads positioned as they would be in-game.</p>
			</div>
			<div class="blender-info-buttons">
				<input type="button" value="Install Extension (Recommended)" @click="install_extension" :class="{ disabled: $core.view.isBusy }"/>
				<input type="button" value="Install Manually (Advanced)" @click="open_extension_archive" :class="{ disabled: $core.view.isBusy }"/>
				<input type="button" value="Go Back" @click="go_back"/>
			</div>
			<div class="blender-info-header blender-info-legacy">
				<h2>Using an older version of Blender?</h2>
				<p>The original add-on supports OBJ files in Blender 2.8 and later.</p>
			</div>
			<div class="blender-info-buttons">
				<input type="button" value="Install Legacy Add-on" @click="start_automatic_install" :class="{ disabled: $core.view.isBusy }"/>
				<input type="button" value="Open Legacy Add-on Folder" @click="open_addon_directory"/>
			</div>
		</div>
	`,

	methods: {
		open_addon_directory() {
			nw.Shell.openItem(constants.BLENDER.LOCAL_DIR);
		},

		async open_extension_archive() {
			using _lock = core.create_busy_lock();

			try {
				nw.Shell.showItemInFolder(await blender.package_extension());
				core.setToast('info', 'Drag wow_export_blender.zip into Blender, or choose "Install from Disk" in Preferences > Get Extensions.', null, -1);
			} catch (e) {
				log.write('Failed to package Blender extension: %s', e.message);
				core.setToast('error', 'Sorry, the extension could not be packaged.', { 'View Log': () => log.openRuntimeLog() }, -1);
			}
		},

		async install_extension() {
			using _lock = core.create_busy_lock();
			core.setToast('progress', 'Installing Blender extension, please wait...', null, -1, false);

			try {
				const installs = await blender.find_supported_installations();
				if (installs.length === 0) {
					core.setToast('error', 'Blender 5.0 or newer was not found. If it is installed, set the Blender Directory in the settings.', {
						'Open Settings': () => this.$modules.settings.setActive()
					}, -1);
					return;
				}

				const archive = await blender.package_extension();
				const installed = [];
				const failed = [];
				const unopened = [];

				for (const install of installs) {
					if (!await blender.has_been_started(install))
						unopened.push(install.name);
					else if (await blender.install_extension(install, archive))
						installed.push(install.name);
					else
						failed.push(install.name);
				}

				const messages = [];
				if (installed.length > 0)
					messages.push(util.format('Extension installed for %s, restart Blender if it is open.', installed.join(', ')));

				if (failed.length > 0)
					messages.push(util.format('Installation failed for %s.', failed.join(', ')));

				if (unopened.length > 0)
					messages.push(util.format('Skipped %s, open it once before installing.', unopened.join(', ')));

				const view_log = failed.length > 0 ? { 'View Log': () => log.openRuntimeLog() } : null;
				core.setToast(failed.length > 0 ? 'error' : installed.length > 0 ? 'success' : 'info', messages.join(' '), view_log, -1);
			} catch (e) {
				log.write('Extension installation failed due to exception: %s', e.message);
				core.setToast('error', 'Sorry, an unexpected error occurred trying to install the extension.', { 'View Log': () => log.openRuntimeLog() }, -1);
			}
		},

		go_back() {
			this.$modules.go_to_landing();
		},

		async start_automatic_install() {
			using _lock = core.create_busy_lock();
			core.setToast('progress', 'Installing Blender add-on, please wait...', null, -1, false);
			log.write('Starting automatic installation of Blender add-on...');

			try {
				const versions = await get_blender_installations();
				let installed = false;

				for (const version of versions) {
					if (is_supported(version)) {
						const addon_path = path.join(constants.BLENDER.DIR, version, constants.BLENDER.ADDON_DIR);
						log.write('Targeting Blender version %s (%s)', version, addon_path);

						await generics.deleteDirectory(addon_path);
						await generics.createDirectory(addon_path);

						const files = await fsp.readdir(constants.BLENDER.LOCAL_DIR, { withFileTypes: true });
						for (const file of files) {
							if (file.isDirectory())
								continue;

							const src_path = path.join(constants.BLENDER.LOCAL_DIR, file.name);
							const dest_path = path.join(addon_path, file.name);

							log.write('%s -> %s', src_path, dest_path);
							await fsp.copyFile(src_path, dest_path);
						}

						installed = true;
					}
				}

				if (installed)
					core.setToast('success', 'The latest add-on version has been installed! (You will need to restart Blender)');
				else {
					log.write('No valid Blender installation found, add-on install failed.');
					core.setToast('error', 'Sorry, a valid Blender 2.8+ installation was not be detected on your system.', null, -1);
				}
			} catch (e) {
				log.write('Installation failed due to exception: %s', e.message);
				core.setToast('error', 'Sorry, an unexpected error occurred trying to install the add-on.', null, -1);
			}
		}
	},

	async checkLocalVersion() {
		log.write('Checking local Blender add-on version...');

		const versions = await get_blender_installations();
		if (versions.length === 0) {
			log.write('Error: User does not have any Blender installations.');
			return;
		}

		log.write('Available Blender installations: %s', versions.length > 0 ? versions.join(', ') : 'None');
		const blender_version = versions.sort((a, b) => blender.compare_versions(blender.parse_version(a), blender.parse_version(b))).pop();

		if (!is_supported(blender_version)) {
			log.write('Latest Blender install does not meet minimum requirements (%s < %s)', blender_version, constants.BLENDER.MIN_VER);
			return;
		}

		const extension_version = await blender.get_extension_version(path.join(constants.BLENDER.DIR, blender_version, constants.BLENDER.EXTENSION_DIR));
		if (extension_version !== null) {
			const latest_extension_version = await blender.get_extension_version(constants.BLENDER.EXTENSION_LOCAL_DIR);
			log.write('Latest extension version: %s, Blender extension version: %s', latest_extension_version?.join('.'), extension_version.join('.'));

			if (latest_extension_version !== null && blender.compare_versions(latest_extension_version, extension_version) > 0)
				prompt_update('A newer version of the Blender extension is available for you.');

			return;
		}

		const latest_manifest = path.join(constants.BLENDER.LOCAL_DIR, constants.BLENDER.ADDON_ENTRY);
		const latest_addon_version = await parse_manifest_version(latest_manifest);

		if (typeof latest_addon_version === 'object') {
			if (latest_addon_version.error === 'file_not_found')
				log.write('Error: Add-on entry file not found: %s', latest_manifest);
			else if (latest_addon_version.error === 'version_pattern_mismatch')
				log.write('Error: Add-on entry file does not contain valid version pattern: %s', latest_manifest);
			else
				log.write('Error: Failed to read add-on entry file (%s): %s', latest_manifest, latest_addon_version.message);

			return;
		}

		const blender_manifest = path.join(constants.BLENDER.DIR, blender_version, constants.BLENDER.ADDON_DIR, constants.BLENDER.ADDON_ENTRY);
		const blender_addon_version = await parse_manifest_version(blender_manifest);

		log.write('Latest add-on version: %s, Blender add-on version: %s', latest_addon_version, blender_addon_version);

		if (typeof blender_addon_version === 'object')
			return;

		if (blender.compare_versions(blender.parse_version(latest_addon_version), blender.parse_version(blender_addon_version)) > 0)
			prompt_update('A newer version of the Blender add-on is available for you.');
	}
};
