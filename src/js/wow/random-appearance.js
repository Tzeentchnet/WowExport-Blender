/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const DBCharacterCustomization = require('../db/caches/DBCharacterCustomization');
const DBCustomizationRequirements = require('../db/caches/DBCustomizationRequirements');
const { get_texture_gating } = require('../ui/character-appearance');

// how often to change something else, in case that two options never fit to each other.
const MAX_CHANGES = 100;

/**
 * @typedef {object} Conflict
 * @property {number} option_id
 * @property {number} needed_option_id
 * @property {Set<number>} compatible - Choices of the needed option
 * @property {boolean} is_texture - Whether a part of the character has no texture because of it
 */

/**
 * Get options whose choice does not fit to that of another option. Blindfolds of demon hunters
 * need certain eyes to have a texture, for example, and earrings certain ears.
 * @param {Map<number, number>} choices - Choice by option
 * @param {number} layout_id
 * @returns {Conflict[]}
 */
const get_conflicts = (choices, layout_id) => {
	const conflicts = [];
	const add_conflicts = (option_id, needed, is_texture) => {
		for (const [needed_option_id, compatible] of needed) {
			// options without a choice look like their first one.
			const first_choice = DBCharacterCustomization.get_choices_for_option(needed_option_id)?.[0];
			if (first_choice !== undefined && !compatible.has(choices.get(needed_option_id) ?? first_choice.id))
				conflicts.push({ option_id, needed_option_id, compatible, is_texture });
		}
	};

	for (const [option_id, choice_id] of choices) {
		add_conflicts(option_id, DBCustomizationRequirements.get_needed_choices(choice_id), false);

		if (DBCharacterCustomization.get_skinned_model_for_choice(choice_id) !== undefined) {
			const { has_ungated, gates } = get_texture_gating(choice_id, layout_id);
			if (!has_ungated)
				add_conflicts(option_id, gates, true);
		}
	}

	return conflicts;
};

/**
 * Get the appearance of a random character. Options which the game does not choose at random
 * either, such as scars and blind eyes, are left out.
 * @param {Shuffle} shuffle
 * @param {object} character
 * @param {number} character.model_id
 * @param {number} character.race_bit
 * @param {number} [character.class_id]
 * @param {Array<{ optionID: number, choiceID: number }>} [chosen] - Choices to keep
 * @returns {Array<{ optionID: number, choiceID: number }>}
 */
const get_random_appearance = (shuffle, { model_id, race_bit, class_id }, chosen = []) => {
	const fixed = new Map(chosen.map(({ optionID, choiceID }) => [optionID, choiceID]));
	const layout_id = DBCharacterCustomization.get_texture_layout_id(model_id);
	const default_options = new Set(DBCharacterCustomization.get_default_options());
	const choices = new Map();

	const get_candidates = option_id => {
		const all = DBCharacterCustomization.get_choices_for_option(option_id) ?? [];
		const available = all.filter(choice => DBCustomizationRequirements.is_available(choice.id, race_bit, class_id));

		// races of NPCs only have choices which are not for players.
		return shuffle(option_id, available.length > 0 || race_bit >= 0 ? available : all).map(choice => choice.id);
	};

	for (const { id } of DBCharacterCustomization.get_options_for_model(model_id) ?? []) {
		const choice_id = fixed.get(id) ?? (default_options.has(id) ? get_candidates(id)[0] : undefined);
		if (choice_id !== undefined)
			choices.set(id, choice_id);
	}

	const resolve = ({ option_id, needed_option_id, compatible, is_texture }) => {
		const needed_choice_id = get_candidates(needed_option_id).find(choice_id => compatible.has(choice_id));

		if (fixed.has(option_id)) {
			choices.set(needed_option_id, needed_choice_id ?? [...compatible][0]);
			return;
		}

		// blindfolds are rare enough to change the eyes instead.
		if (is_texture && needed_choice_id !== undefined && !fixed.has(needed_option_id)) {
			choices.set(needed_option_id, needed_choice_id);
			return;
		}

		const fits = choice_id => get_conflicts(new Map(choices).set(option_id, choice_id), layout_id).every(conflict => conflict.option_id !== option_id);
		const choice_id = get_candidates(option_id).find(fits);

		if (choice_id !== undefined)
			choices.set(option_id, choice_id);
		else
			choices.delete(option_id);
	};

	// a change can make something else not fit anymore, but it is up to the caller what to combine.
	for (let changes = 0; changes < MAX_CHANGES; changes++) {
		const conflict = get_conflicts(choices, layout_id).find(({ option_id, needed_option_id }) => !fixed.has(option_id) || !fixed.has(needed_option_id));
		if (conflict === undefined)
			break;

		resolve(conflict);
	}

	return [...choices].map(([optionID, choiceID]) => ({ optionID, choiceID }));
};

module.exports = { get_random_appearance, get_conflicts };
