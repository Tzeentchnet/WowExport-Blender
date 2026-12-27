/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const MAX_SUGGESTIONS = 5;
const MIN_SIMILARITY = 0.5;

// what is shorter or rarer than this in names of files is more likely to be an abbreviation or a typo than a word.
const MIN_WORD_LENGTH = 3;
const MIN_WORD_COUNT = 5;

const PART_OF_WORD = 0;
const PART_OF_COMPOUND = 1;
const WHOLE_WORD = 2;

const MIN_PART_LENGTH = 6;

const get_terms = query => query.toLowerCase().replaceAll('\\', '/').split(/\s+/).filter(term => term.length > 0);
const simplify = text => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/**
 * Tells how close a match is, of which lower ones are first.
 * @callback GetRank
 * @param {string} name
 * @param {string} text - Contains all of the terms, which name does not have to
 * @param {string[]} terms
 * @returns {number}
 */

/** @type {GetRank} */
const get_default_rank = (name, text, terms) => {
	const phrase = terms.join(' ');
	if (name === phrase || text === phrase)
		return 0;

	if (name.startsWith(phrase))
		return 1;

	return terms.every(term => name.includes(term)) ? 2 : 3;
};

/**
 * Create a rank which has whole words first, for names of files. These are often written without anything
 * between their words, such as goblintrike. This is told apart from flamestrike by which words there are.
 * @param {Iterable<string>} texts - Everything that is searched in
 * @returns {GetRank}
 */
const create_word_rank = (texts) => {
	const counts = new Map();
	for (const text of texts) {
		for (const word of text.toLowerCase().match(/\p{L}+/gu) ?? [])
			counts.set(word, (counts.get(word) ?? 0) + 1);
	}

	const is_word = text => text.length >= MIN_WORD_LENGTH && counts.get(text) >= MIN_WORD_COUNT;

	const known = new Map([['', true]]);
	const is_made_of_words = (text) => {
		if (!known.has(text))
			known.set(text, is_word(text) || Array.from(text).some((_, i) => is_word(text.slice(0, i)) && is_made_of_words(text.slice(i))));

		return known.get(text);
	};

	const get_match = (text, term) => {
		let match = PART_OF_WORD;
		for (let start = text.indexOf(term); start !== -1; start = text.indexOf(term, start + 1)) {
			const end = start + term.length;
			const before = /^\p{L}/u.test(term) ? /\p{L}*$/u.exec(text.slice(0, start))[0] : '';
			const after = /\p{L}$/u.test(term) ? /^\p{L}*/u.exec(text.slice(end))[0] : '';

			if (before === '' && after === '')
				return WHOLE_WORD;

			// flamestrike could be flames and trike, but strike is a word too.
			const is_other_word = before !== '' && is_word(before.at(-1) + term) && is_made_of_words(before.slice(0, -1))
				|| after !== '' && is_word(term + after[0]) && is_made_of_words(after.slice(1)) && after !== 's';

			if (!is_other_word && is_made_of_words(before) && (is_made_of_words(after) || after === 's'))
				match = PART_OF_COMPOUND;
		}

		return match;
	};

	const get_worst_match = (text, terms) => Math.min(...terms.map(term => get_match(text, term)));

	return (name, text, terms) => {
		const rank = get_default_rank(name, text, terms);
		if (rank === 0)
			return rank;

		const in_name = get_worst_match(name, terms);
		if (in_name === WHOLE_WORD)
			return 1;

		const in_text = get_worst_match(text, terms);
		if (in_text === WHOLE_WORD)
			return 2;

		if (in_name === PART_OF_COMPOUND)
			return 3;

		return in_text === PART_OF_COMPOUND ? 4 : 4 + rank;
	};
};

/**
 * Find everything that contains all words of a query, starting with the closest matches.
 * @template T
 * @param {Iterable<T>} items
 * @param {string} query - Matches everything if it is empty
 * @param {function(T): string} get_text - Text to search in
 * @param {function(T): string} [get_name] - Most important part of the text
 * @param {GetRank} [get_rank]
 * @returns {T[]}
 */
const search = (items, query, get_text, get_name = get_text, get_rank = get_default_rank) => {
	const terms = get_terms(query);
	if (terms.length === 0)
		return [...items];

	const matches = [];
	for (const item of items) {
		const text = get_text(item).toLowerCase();
		if (terms.every(term => text.includes(term)))
			matches.push({ item, text, rank: get_rank(get_name(item).toLowerCase(), text, terms) });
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
 * Get the longest part of a name that any of the texts has at the start of a word, such as goblintrike for
 * goblintrikemount. It is written like in the text, and does not have to be the whole word there.
 * @param {string} name
 * @param {Iterable<string>} texts
 * @returns {string|undefined} undefined if there is only a small part or none
 */
const find_common_part = (name, texts) => {
	// numbers at the ends are for variants of the same thing.
	const wanted = simplify(name).replace(/^\d+|\d+$/g, '');
	let length = Math.max(MIN_PART_LENGTH, Math.ceil(wanted.length / 2)) - 1;
	let part;

	for (const text of texts) {
		const lower_case = text.toLowerCase();
		for (const { index } of lower_case.matchAll(/(?<![\p{L}\p{N}])[\p{L}\p{N}]/gu)) {
			for (let start = 0; start < wanted.length - length; start++) {
				let position = index, matched = start, end = index;
				while (position < lower_case.length && matched < wanted.length) {
					if (lower_case[position] === wanted[matched]) {
						matched++;
						end = ++position;
					} else if ('_- '.includes(lower_case[position])) {
						position++;
					} else {
						break;
					}
				}

				if (matched - start > length) {
					length = matched - start;
					part = lower_case.slice(index, end);
				}
			}
		}
	}

	return part;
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

module.exports = { get_terms, search, create_word_rank, suggest, find_common_part, get_page, format_float, round };
