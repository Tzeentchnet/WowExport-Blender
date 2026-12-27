/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

/**
 * Get the doodads of a building which are in the chosen sets.
 *
 * A few buildings have the same doodads in several sets, and maps always use the first set along with
 * another. In exports these would be in the same place, so only the first of them is returned.
 * @param {{ doodadSets: object[], doodads: object[], fileDataIDs?: ArrayLike<number>, doodadNames?: object }} wmo
 * @param {Object<number, { checked: boolean }>} [mask] - By the index of a set. There are none without it.
 * @returns {Array<{ set: object, doodads: object[] }>}
 */
const get_chosen_doodads = ({ doodadSets = [], doodads = [], fileDataIDs, doodadNames }, mask) => {
	const known = new Set();
	const is_new = ({ offset, position, rotation, scale }) => {
		const file = fileDataIDs?.[offset] ?? doodadNames?.[offset];
		const key = [file, ...position, ...rotation, scale].join();
		return !known.has(key) && known.add(key);
	};

	return doodadSets.filter((_, index) => mask?.[index]?.checked).map(set => ({
		set,
		doodads: doodads.slice(set.firstInstanceIndex, set.firstInstanceIndex + set.doodadCount).filter(is_new)
	}));
};

module.exports = { get_chosen_doodads };
