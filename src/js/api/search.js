/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const MAX_SUGGESTIONS = 5;
const MIN_SIMILARITY = 0.5;

const get_terms = query => query.toLowerCase().replaceAll('\\', '/').split(/\s+/).filter(term => term.length > 0);
const simplify = text => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/**
 * Find everything that contains all words of a query, starting with the closest matches.
 * @template T
 * @param {Iterable<T>} items
 * @param {string} query - Matches everything if it is empty
 * @param {function(T): string} get_text - Text to search in
 * @param {function(T): string} [get_name] - Most important part of the text
 * @returns {T[]}
 */
const search = (items, query, get_text, get_name = get_text) => {
	const terms = get_terms(query);
	const phrase = terms.join(' ');

	if (terms.length === 0)
		return [...items];

	const matches = [];
	for (const item of items) {
		const text = get_text(item).toLowerCase();
		if (!terms.every(term => text.includes(term)))
			continue;

		const name = get_name(item).toLowerCase();
		let rank = 3;
		if (name === phrase || text === phrase)
			rank = 0;
		else if (name.startsWith(phrase))
			rank = 1;
		else if (terms.every(term => name.includes(term)))
			rank = 2;

		matches.push({ item, text, rank });
	}

	matches.sort((a, b) => a.rank - b.rank || a.text.length - b.text.length || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));
	return matches.map(match => match.item);
};

const get_letter_pairs = (text) => {
	const letters = simplify(text);
	const pairs = new Set();
	for (let i = 0; i < letters.length - 1; i++)
		pairs.add(letters.substring(i, i + 2));

	return pairs;
};

/**
 * Get what has a similar name to something that does not exist, by how many pairs of
 * letters they have in common.
 * @param {Iterable<string>} candidates
 * @param {string} name
 * @param {function(string): string} [get_name]
 * @returns {string[]}
 */
const suggest = (candidates, name, get_name = candidate => candidate) => {
	const wanted = get_letter_pairs(name);
	const matches = [];

	for (const candidate of candidates) {
		const pairs = get_letter_pairs(get_name(candidate));
		const similarity = 2 * pairs.intersection(wanted).size / (pairs.size + wanted.size);
		if (similarity >= MIN_SIMILARITY)
			matches.push({ candidate, similarity });
	}

	matches.sort((a, b) => b.similarity - a.similarity);
	return matches.slice(0, MAX_SUGGESTIONS).map(match => match.candidate);
};

/**
 * Get a part of a list, along with how long all of it is.
 * @param {Array} items
 * @param {{ limit: number, offset?: number }} page
 * @param {function(any, number): any} [format]
 * @returns {{ total: number, items: Array }}
 */
const get_page = (items, { limit, offset = 0 }, format = item => item) => {
	return { total: items.length, items: items.slice(offset, offset + limit).map(format) };
};

/**
 * Get a float with as few digits as it needs, instead of all those that it has as a double.
 * @param {number} value
 * @returns {number}
 */
const format_float = (value) => {
	for (let digits = 6; digits < 9 && Number.isFinite(value); digits++) {
		const rounded = Number(value.toPrecision(digits));
		if (Math.fround(rounded) === Math.fround(value))
			return rounded;
	}

	return value;
};

/**
 * Get a number with at most three decimals, which are millimetres if it is a length.
 * @param {number} value
 * @returns {number}
 */
const round = value => Math.round(value * 1000) / 1000 + 0;

module.exports = { search, suggest, get_page, format_float, round };
