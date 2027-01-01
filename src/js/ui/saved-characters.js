/*!
	Part of wow.export (https://github.com/Kruithne/wow.export), License: MIT
	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */

// Characters which the user has saved in My Characters, as a .json file for each of them.
const os = require('os');
const path = require('path');
const fsp = require('fs').promises;
const core = require('../core');
const { SHOULDER_SLOT_L, SHOULDER_SLOT_R } = require('../wow/EquipmentSlots');

const PATTERN_FILE_NAME = /^(.+)-(\d{5})\.json$/;

/**
 * @typedef {object} SavedCharacter
 * @property {number} race_id
 * @property {number} model_id
 * @property {Array<{ optionID: number, choiceID: number }>} choices
 * @property {Object<number, number>} equipment - Item ids by slot
 * @property {Object<number, number>} equipment_skins - Versions of these items by slot
 * @property {object} [guild_tabard]
 * @property {CustomGeoset[]} geosets - What the user has changed by hand, see custom-geosets.js
 */

const get_default_directory = () => path.join(os.homedir(), 'wow.export', 'My Characters');

const get_directory = () => core.view.config.characterExportPath?.trim() || get_default_directory();

/**
 * Copy the item on the left shoulder to the right one, for characters from before they had a
 * slot each.
 * @param {Object<number, number>} equipment - mutated
 * @param {Object<number, number>} equipment_skins - mutated
 */
const expand_shoulder_slots = (equipment, equipment_skins) => {
	if (equipment[SHOULDER_SLOT_L] === undefined)
		return;

	equipment[SHOULDER_SLOT_R] = equipment[SHOULDER_SLOT_L];

	if (equipment_skins[SHOULDER_SLOT_L] !== undefined)
		equipment_skins[SHOULDER_SLOT_R] = equipment_skins[SHOULDER_SLOT_L];
};

/**
 * Get what is in the file of a character, which can be from an earlier version.
 * @param {string} content
 * @returns {SavedCharacter}
 */
const parse = (content) => {
	const data = JSON.parse(content);
	const equipment = data.equipment || {};
	const equipment_skins = data.equipment_skins || {};

	if (!data.version || data.version < 2)
		expand_shoulder_slots(equipment, equipment_skins);

	return { ...data, choices: data.choices || [], geosets: data.geosets || [], equipment, equipment_skins };
};

/**
 * Get all characters which have been saved.
 * @returns {Promise<Array<{ name: string, id: string, file_name: string }>>}
 */
const list = async () => {
	let files;
	try {
		files = await fsp.readdir(get_directory());
	} catch {
		// it is created along with the first character.
		return [];
	}

	return files.flatMap(file_name => {
		const match = file_name.match(PATTERN_FILE_NAME);
		return match ? [{ name: match[1], id: match[2], file_name }] : [];
	});
};

/**
 * Read a character which has been saved.
 * @param {string} file_name
 * @returns {Promise<SavedCharacter>}
 */
const read = async (file_name) => parse(await fsp.readFile(path.join(get_directory(), file_name), 'utf8'));

module.exports = { get_default_directory, get_directory, expand_shoulder_slots, parse, list, read };
