/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
import fs from 'node:fs/promises';
import path from 'node:path';

// Read by create_links() in common/src/lib.rs
const LINK_LIST = 'links.txt';

/**
 * Check if an entry of a ZIP file is a link. Its content is the path that it leads to.
 * @param {object} entry - entry from adm-zip, which would extract it as a file
 * @returns {boolean}
 */
export function is_zip_link(entry) {
	// the upper half has the mode of the file on Unix, which starts with its type.
	return entry.attr >>> 28 === 0o12;
}

/**
 * List the links of a build in a file next to them, as packages can only have files. The installer
 * and updater create them from it. Builds without links do not have this file.
 * @param {string} dir - directory of the build
 * @param {string[]} files - everything in it
 * @returns {Promise<Set<string>>} which of the files are links
 */
export async function write_link_list(dir, files) {
	const links = new Set();
	let list = '';

	for (const file of files) {
		if (!(await fs.lstat(file)).isSymbolicLink())
			continue;

		links.add(file);
		list += `${path.relative(dir, file)}\t${await fs.readlink(file)}\n`.replace(/\\/g, '/');
	}

	if (links.size > 0)
		await fs.writeFile(path.join(dir, LINK_LIST), list);

	return links;
}
