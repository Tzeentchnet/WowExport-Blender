/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

const get_hash = (text) => {
	let hash = 0x811C9DC5;
	for (let i = 0; i < text.length; i++)
		hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);

	// texts often only differ at their end, which would otherwise hardly change the order.
	hash = Math.imul(hash ^ (hash >>> 16), 0x85EBCA6B);
	hash = Math.imul(hash ^ (hash >>> 13), 0xC2B2AE35);
	return (hash ^ (hash >>> 16)) >>> 0;
};

/**
 * Put things in a random order.
 * @template T
 * @callback Shuffle
 * @param {string|number} subject - What this is for, as the order is different for each
 * @param {Iterable<T>} items
 * @param {function(T): string|number} [get_id]
 * @returns {T[]}
 */

/**
 * Create a function which puts things in a random order, that is always the same for a seed. The
 * place of each thing only depends on itself. So if the game gets something new, the order of what
 * was there before stays, and most of what has been created with a seed can be created again.
 * @param {number} seed
 * @returns {Shuffle}
 */
const create_shuffle = (seed) => (subject, items, get_id = item => item.id) => {
	const entries = Array.from(items, item => ({ item, hash: get_hash(seed + ':' + subject + ':' + get_id(item)) }));
	return entries.sort((a, b) => a.hash - b.hash).map(entry => entry.item);
};

/**
 * Create a function which takes the place of Math.random(), but always returns the same for a seed.
 * @param {number} seed
 * @returns {function(string|number): number} Called with what this is for, as the number is different for each
 */
const create_random = (seed) => (subject) => get_hash(seed + ':' + subject) / 2 ** 32;

const MAX_SEED = 999999;

/**
 * Get a seed which is short enough to tell somebody.
 * @returns {number}
 */
const create_seed = () => 1 + Math.floor(Math.random() * MAX_SEED);

module.exports = { create_shuffle, create_random, create_seed };
