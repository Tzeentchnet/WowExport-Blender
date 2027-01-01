/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// Geosets that the user switched on or off by hand, in place of what a character has on its own.

/**
 * @typedef {object} CustomGeoset
 * @property {number} id
 * @property {number} [index] - Which of those with this id, as models can have several. All if left out.
 * @property {boolean} checked
 */

// the body has no group, although its id is in that of hairstyles.
const get_group = (id) => id === 0 ? null : Math.floor(id / 100);

/**
 * Get what has been changed by hand.
 * @param {Array<{ id: number, checked: boolean, automatic?: boolean }>} geosets
 * @returns {CustomGeoset[]}
 */
const get_changes = (geosets) => {
	const counts = new Map();

	return geosets.flatMap(({ id, checked, automatic }) => {
		const index = counts.get(id) ?? 0;
		counts.set(id, index + 1);

		return automatic === undefined || checked === automatic ? [] : [{ id, index, checked }];
	});
};

/**
 * @param {Array<{ id: number, checked: boolean }>} geosets - mutated
 * @param {CustomGeoset[]} changes
 */
const apply_changes = (geosets, changes) => {
	const counts = new Map();

	for (const geoset of geosets) {
		const index = counts.get(geoset.id) ?? 0;
		counts.set(geoset.id, index + 1);

		const change = changes.find(change => change.id === geoset.id && (change.index ?? index) === index);
		if (change !== undefined)
			geoset.checked = change.checked;
	}
};

/**
 * Update the geosets of a character after its look has changed. What was changed by hand stays,
 * except for groups that the look has changed: new boots are visible, even if the old ones were not.
 * @param {Array<{ id: number, checked: boolean, automatic?: boolean }>} geosets - mutated
 * @param {function} apply_look - Sets which of them are checked without any changes
 * @param {CustomGeoset[]|null} [changes] - Use these instead, such as those of a saved character
 */
const update = (geosets, apply_look, changes = null) => {
	const previous = geosets.map(({ automatic }) => automatic);
	const kept = changes ?? get_changes(geosets);

	apply_look();

	const changed_groups = new Set();
	for (const [i, geoset] of geosets.entries()) {
		geoset.automatic = geoset.checked;

		if (changes === null && previous[i] !== geoset.automatic)
			changed_groups.add(get_group(geoset.id));
	}

	apply_changes(geosets, kept.filter(({ id }) => !changed_groups.has(get_group(id))));
};

/**
 * Undo everything that was changed by hand.
 * @param {Array<{ checked: boolean, automatic?: boolean }>} geosets - mutated
 */
const reset = (geosets) => {
	for (const geoset of geosets)
		geoset.checked = geoset.automatic ?? geoset.checked;
};

module.exports = { get_changes, apply_changes, update, reset };
