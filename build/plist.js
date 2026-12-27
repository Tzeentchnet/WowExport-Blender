/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// Property lists of macOS are changed as text, so that builds for it can be made on other systems.

/**
 * Remove keys from a property list along with their values, if it has them.
 * @param {string} content
 * @param {string[]} keys
 * @returns {string}
 */
export const remove_plist_keys = (content, keys) => {
	for (const key of keys) {
		// values are on a single line, or end with the same indentation as the key.
		content = content.replace(new RegExp(`^(\\t*)<key>${key}</key>\\n\\1<(\\w+)(?:/>|>.*</\\2>|>\\n(?:.*\\n)*?\\1</\\2>)\\n`, 'm'), '');

		if (content.includes(`<key>${key}</key>`))
			throw new Error(`Unable to remove ${key} from the property list`);
	}

	return content;
};

/**
 * Replace a string in a property list.
 * @param {string} content
 * @param {string} key
 * @param {string} value
 * @returns {string}
 */
export const set_plist_string = (content, key, value) => {
	const pattern = new RegExp(`(<key>${key}</key>\\s*<string>)[^<]*`);
	if (!pattern.test(content))
		throw new Error(`Unable to find ${key} in the property list`);

	return content.replace(pattern, (match, start) => start + value);
};
