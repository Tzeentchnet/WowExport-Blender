/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>
	License: MIT

	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
*/

const log = require('../../log');
const db2 = require('../../casc/db2');

// maps FileDataID -> { raceID, genderIndex, classID, positionIndex }
const file_data_to_info = new Map();

// maps race ID -> [male, female], each being { raceID, genderIndex } of whose models it uses
const race_fallbacks = new Map();

let is_initialized = false;
let init_promise = null;

const GENDER_ANY = 2;

const initialize = async () => {
	if (is_initialized)
		return;

	if (init_promise)
		return init_promise;

	init_promise = (async () => {
		log.write('Loading ComponentModelFileData...');

		for (const [id, row] of await db2.ComponentModelFileData.getAllRows()) {
			file_data_to_info.set(id, {
				raceID: row.RaceID,
				genderIndex: row.GenderIndex,
				classID: row.ClassID,
				positionIndex: row.PositionIndex
			});
		}

		// versions of the game from before there were such races do not have these columns.
		for (const [id, row] of await db2.ChrRaces.getAllRows()) {
			race_fallbacks.set(id, [
				{ raceID: row.MaleModelFallbackRaceID, genderIndex: row.MaleModelFallbackSex },
				{ raceID: row.FemaleModelFallbackRaceID, genderIndex: row.FemaleModelFallbackSex }
			]);
		}

		log.write('Loaded ComponentModelFileData for %d models', file_data_to_info.size);
		is_initialized = true;
		init_promise = null;
	})();

	return init_promise;
};

/**
 * Get whose models a character can wear, starting with its own. Many races do not have models
 * for all items, or none at all, and use those of another one.
 * @param {number} race_id
 * @param {number} gender_index - 0=male, 1=female
 * @returns {Array<{ raceID: number, genderIndex: number }>}
 */
const get_wearers = (race_id, gender_index) => {
	const wearers = [];
	let wearer = { raceID: race_id, genderIndex: gender_index };

	// such as some Earthen, which use those of other Earthen, who use those of dwarves
	while (wearer?.raceID > 0 && !wearers.some(({ raceID }) => raceID === wearer.raceID)) {
		wearers.push(wearer);
		wearer = race_fallbacks.get(wearer.raceID)?.[wearer.genderIndex];
	}

	return wearers;
};

/**
 * Filter a list of FileDataIDs to find the best match for race/gender
 * @param {number[]} file_data_ids - list of candidate FileDataIDs
 * @param {number} race_id - character race ID
 * @param {number} gender_index - 0=male, 1=female
 * @returns {number|null} - best matching FileDataID or null if there is none
 */
const getModelForRaceGender = (file_data_ids, race_id, gender_index) => {
	if (!file_data_ids || file_data_ids.length === 0)
		return null;

	// if only one option, return it
	if (file_data_ids.length === 1)
		return file_data_ids[0];

	const find = (race_id, gender_index) => file_data_ids.find(fdid => {
		const info = file_data_to_info.get(fdid);
		return info?.raceID === race_id && (gender_index === undefined || info.genderIndex === gender_index);
	});

	for (const { raceID, genderIndex } of get_wearers(race_id, gender_index)) {
		const model = find(raceID, genderIndex) ?? find(raceID, GENDER_ANY);
		if (model !== undefined)
			return model;
	}

	// if all of them are for other races, such as helmets on dracthyr, none would fit
	return find(0) ?? file_data_ids.find(fdid => !file_data_to_info.has(fdid)) ?? null;
};

/**
 * Get two models for left/right shoulders based on PositionIndex.
 * Filters by race/gender and returns models with PositionIndex 0 (left) and 1 (right).
 * @param {number[]} file_data_ids - list of candidate FileDataIDs
 * @param {number} race_id - character race ID
 * @param {number} gender_index - 0=male, 1=female
 * @returns {{left: number|null, right: number|null}}
 */
const getModelsForRaceGenderByPosition = (file_data_ids, race_id, gender_index) => {
	const get_model = position => {
		const candidates = file_data_ids?.filter(fdid => file_data_to_info.get(fdid)?.positionIndex === position);
		return getModelForRaceGender(candidates, race_id, gender_index);
	};

	return { left: get_model(0), right: get_model(1) };
};

/**
 * Check if a FileDataID has ComponentModelFileData entry
 * @param {number} file_data_id
 * @returns {boolean}
 */
const hasEntry = (file_data_id) => {
	return file_data_to_info.has(file_data_id);
};

/**
 * Get info for a FileDataID
 * @param {number} file_data_id
 * @returns {object|null}
 */
const getInfo = (file_data_id) => {
	return file_data_to_info.get(file_data_id) || null;
};

module.exports = {
	initialize,
	getModelForRaceGender,
	getModelsForRaceGenderByPosition,
	hasEntry,
	getInfo
};
