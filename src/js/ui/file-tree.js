/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

/**
 * @typedef {object} Folder
 * @property {string} path
 * @property {string} name
 * @property {number} depth - How many folders it is in
 * @property {string[]} items - All files in it, including those in other folders inside of it
 */

/**
 * @typedef {object} TreeRow - Either a folder or a file
 * @property {string} name
 * @property {number} depth
 * @property {Folder} [folder]
 * @property {boolean} [is_open]
 * @property {string} [item] - Entry of the list
 */

const compare = (a, b) => a < b ? -1 : Number(a > b);

// files of old versions of the game have backslashes.
const get_separator = (item, start) => {
	for (let i = start; i < item.length; i++) {
		const char = item[i];
		if (char === '/' || char === '\\')
			return i;
	}

	return -1;
};

/**
 * Shows a list of files by folder. Only folders which are open are looked into, as there can be
 * more than two million files.
 */
class FileTree {
	/**
	 * @param {string[]} items - Paths of files, which can have something after their name
	 */
	constructor(items) {
		this.root = { path: '', name: '', depth: -1, items };
		this._contents = new Map();
	}

	/**
	 * Get what is visible while certain folders are open.
	 * @param {function(string): boolean} is_open - Called with the path of a folder
	 * @returns {TreeRow[]} folders by name, each followed by the files in it, which stay in their order
	 */
	get_rows(is_open) {
		const rows = [];

		const add_contents = (parent) => {
			const { folders, files } = this._get_contents(parent);
			const depth = parent.depth + 1;

			for (const folder of folders) {
				const row = { name: folder.name, depth, folder, is_open: is_open(folder.path) };
				rows.push(row);

				if (row.is_open)
					add_contents(folder);
			}

			for (const item of files)
				rows.push({ name: item.slice(parent.path.length), depth, item });
		};

		add_contents(this.root);
		return rows;
	}

	/**
	 * @private
	 * @param {Folder} parent
	 * @returns {{ folders: Folder[], files: string[] }}
	 */
	_get_contents(parent) {
		let contents = this._contents.get(parent.path);
		if (contents !== undefined)
			return contents;

		const start = parent.path.length;
		const folders = new Map();
		const files = [];
		let folder = null;

		for (const item of parent.items) {
			// files of the same folder are usually next to each other
			if (folder === null || !item.startsWith(folder.path)) {
				const end = get_separator(item, start);
				if (end === -1) {
					files.push(item);
					continue;
				}

				const path = item.slice(0, end + 1);
				folder = folders.get(path) ?? { path, name: item.slice(start, end), depth: parent.depth + 1, items: [] };
				folders.set(path, folder);
			}

			folder.items.push(item);
		}

		contents = { folders: [...folders.values()].sort((a, b) => compare(a.name, b.name)), files };
		this._contents.set(parent.path, contents);
		return contents;
	}
}

module.exports = FileTree;
