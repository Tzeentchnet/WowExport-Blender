/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
import fs from 'node:fs/promises';
import os from 'node:os';

// Builds can be made on the computer of anyone, and these often have their name in them.
const get_private_dirs = () => [os.homedir(), process.cwd()];

/**
 * Get the arguments for cargo which replace private paths, as Rust adds the path of each source
 * file that can fail. They are added to the flags in .cargo/config.toml, unlike RUSTFLAGS.
 * @param {string} target - name of the target, such as aarch64-apple-darwin
 * @param {string[]} [dirs]
 * @returns {string[]}
 */
export function get_cargo_args(target, dirs = get_private_dirs()) {
	// the last one that fits is used, so the folder of the build comes after the one it may be in.
	const flags = dirs.map((dir, index) => `--remap-path-prefix=${dir}=${index === 0 ? '~' : '.'}`);
	return ['--config', `target.${target}.rustflags=${JSON.stringify(flags)}`];
}

/**
 * Get the arguments for tar which leave out who owns the files.
 * @param {string} version - what tar prints for --version, as macOS and Linux have different ones
 * @returns {string[]}
 */
export function get_tar_args(version) {
	const owner = version.includes('bsdtar') ? ['--uid', '0', '--gid', '0'] : ['--owner=0', '--group=0'];
	return [...owner, '--numeric-owner'];
}

/**
 * Make sure that a file which is part of a build has no private paths in it.
 * @param {string} file
 * @param {string[]} [dirs]
 */
export async function check_private_paths(file, dirs = get_private_dirs()) {
	const to_text = data => data.toString('latin1').toLowerCase();
	const text = to_text(await fs.readFile(file));

	for (const dir of dirs) {
		// paths of Windows are escaped in JavaScript, and its programs can have two bytes for each character.
		for (const variant of [dir, dir.replaceAll('\\', '\\\\'), dir.replaceAll('\\', '/')]) {
			if (text.includes(to_text(Buffer.from(variant))) || text.includes(to_text(Buffer.from(variant, 'utf16le'))))
				throw new Error(`${file} includes the path ${dir} of this computer`);
		}
	}
}
