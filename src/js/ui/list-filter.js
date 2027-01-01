/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// words are between spaces or commas, unless they are in quotes. The last quote is missing while typing.
const PATTERN_TERM = /"([^"]*)"?|[^\s,"]+/g;

/**
 * Split what the user is searching for into words, or several words if they are in quotes.
 * @param {string} text
 * @returns {string[]}
 */
const get_terms = (text) => Array.from(text.toLowerCase().matchAll(PATTERN_TERM), ([match, quoted]) => (quoted ?? match).trim()).filter(term => term.length > 0);

/**
 * Get the entries of a list which have all words that the user is searching for, in any order.
 * @template T
 * @param {T[]} items
 * @param {string} text
 * @param {boolean} is_regex - If text is a regular expression. Those which are not valid match everything.
 * @param {function(T): string} [get_text]
 * @returns {T[]}
 */
const filter_list = (items, text, is_regex, get_text = item => item) => {
	if (is_regex) {
		try {
			const pattern = new RegExp(text.trim(), 'i');
			return items.filter(item => pattern.test(get_text(item)));
		} catch {
			return items;
		}
	}

	const terms = get_terms(text);
	if (terms.length === 0)
		return items;

	return items.filter(item => {
		const item_text = get_text(item).toLowerCase();
		return terms.every(term => item_text.includes(term));
	});
};

module.exports = { get_terms, filter_list };
