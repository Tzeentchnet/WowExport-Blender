/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const log = require('../../log');
const db2 = require('../../casc/db2');
const { CLASS_DEATH_KNIGHT, CLASS_DEMON_HUNTER, ALL_CLASSES, get_class_mask, get_allowed_classes, allows_race } = require('../../wow/player-masks');

// a choice is for players, NPCs or both.
const REQUIREMENT_PLAYER = 0x1;

// these have choices of their own, while all other classes have the same ones.
const SPECIAL_CLASSES = [CLASS_DEATH_KNIGHT, CLASS_DEMON_HUNTER];
const ORDINARY_CLASSES = SPECIAL_CLASSES.reduce((mask, class_id) => mask & ~get_class_mask(class_id), ALL_CLASSES);

const requirements = new Map();

/** @type {Map<number, Map<number, Set<number>>>} */
const needed_choices = new Map();

let init_promise = null;

const initialize = () => init_promise ??= (async () => {
	const rows = await db2.ChrCustomizationReq.getAllRows();
	const choices = await db2.ChrCustomizationChoice.getAllRows();
	const needed_by_requirement = Map.groupBy((await db2.ChrCustomizationReqChoice.getAllRows()).values(), row => row.ChrCustomizationReqID);

	for (const [choice_id, choice] of choices) {
		const needed = new Map();
		for (const { ChrCustomizationChoiceID: needed_id } of needed_by_requirement.get(choice.ChrCustomizationReqID) ?? []) {
			const option_id = choices.get(needed_id)?.ChrCustomizationOptionID;
			if (option_id !== undefined)
				needed.set(option_id, (needed.get(option_id) ?? new Set()).add(needed_id));
		}

		if (needed.size > 0)
			needed_choices.set(choice_id, needed);

		const row = rows.get(choice.ChrCustomizationReqID);
		if (row !== undefined)
			requirements.set(choice_id, { is_for_players: (row.ReqType & REQUIREMENT_PLAYER) !== 0, classes: get_allowed_classes(row.ClassMask), race_masks: row.RaceMasks ?? -1 });
	}

	log.write('Loaded requirements of %d customization choices', requirements.size);
})();

/**
 * Check whether a player can have a customization.
 * @param {number} choice_id
 * @param {number} race_bit
 * @param {number} [class_id] - Without it, only what is not limited to certain classes
 * @returns {boolean}
 */
const is_available = (choice_id, race_bit, class_id) => {
	const requirement = requirements.get(choice_id);
	if (requirement === undefined)
		return true;

	const classes = class_id === undefined ? ORDINARY_CLASSES : get_class_mask(class_id);
	return requirement.is_for_players && (requirement.classes & classes) !== 0 && allows_race(requirement.race_masks, race_bit);
};

/**
 * Check whether only NPCs can have a customization.
 * @param {number} choice_id
 * @returns {boolean}
 */
const is_npc_only = (choice_id) => requirements.get(choice_id)?.is_for_players === false;

/**
 * Get the class which a customization is limited to, if there is only one.
 * @param {number} choice_id
 * @returns {number|undefined}
 */
const get_special_class = (choice_id) => {
	const requirement = requirements.get(choice_id);
	if (!requirement?.is_for_players || (requirement.classes & ORDINARY_CLASSES) !== 0)
		return undefined;

	const classes = SPECIAL_CLASSES.filter(class_id => requirement.classes & get_class_mask(class_id));
	return classes.length === 1 ? classes[0] : undefined;
};

/**
 * Get what a customization can only be combined with, such as earrings which need certain ears.
 * @param {number} choice_id
 * @returns {Map<number, Set<number>>} Choices by option, where one of each option is needed
 */
const get_needed_choices = (choice_id) => needed_choices.get(choice_id) ?? new Map();

module.exports = { ensureInitialized: initialize, is_available, is_npc_only, get_special_class, get_needed_choices };
