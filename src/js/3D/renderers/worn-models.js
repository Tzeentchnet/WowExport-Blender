/*!
	Part of wow.export (https://github.com/Kruithne/wow.export), License: MIT
	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */

// Characters consist of several models, where those of items and some customizations
// move along with that of the character itself.
const { ATTACHMENT_ID } = require('../../wow/EquipmentSlots');

const SLOT_MAIN_HAND = 16;
const SLOT_OFF_HAND = 17;

/**
 * Close the hands of a character which hold something. This is part of its next pose.
 * @param {M2RendererGL} character
 * @param {Map<number, { renderers: Array<{ attachment_id: number }> }>} equipment - by slot
 */
const update_hand_grip = (character, equipment) => {
	if (!character.setHandGrip)
		return;

	let close_right = false;
	let close_left = false;

	const main_hand = equipment.get(SLOT_MAIN_HAND);
	const off_hand = equipment.get(SLOT_OFF_HAND);

	if (main_hand?.renderers?.length > 0) {
		// bows use left-hand attachment despite being main-hand items
		if (main_hand.renderers.some(entry => entry.attachment_id === ATTACHMENT_ID.HAND_LEFT))
			close_left = true;
		else
			close_right = true;
	}

	// shields don't require grip (attached to wrist)
	if (off_hand?.renderers?.length > 0 && !off_hand.renderers.some(entry => entry.attachment_id === ATTACHMENT_ID.SHIELD))
		close_left = true;

	character.setHandGrip(close_right, close_left);
};

/**
 * Render everything that is part of a character, but has a model of its own.
 * @param {M2RendererGL} character - has to be posed already
 * @param {object} models
 * @param {Map} [models.equipment] - by slot, with an attachment point for each model
 * @param {Map} [models.collections] - by slot, with models that share the skeleton of the character
 * @param {Map} [models.skinned] - models of customizations, which also share its skeleton
 * @param {number} delta_time - how far to move their glows and textures along, in seconds
 * @param {Float32Array} view_matrix
 * @param {Float32Array} projection_matrix
 */
const render_worn_models = (character, { equipment, collections, skinned }, delta_time, view_matrix, projection_matrix) => {
	const render = renderer => {
		renderer.updateEffects?.(delta_time);
		renderer.render(view_matrix, projection_matrix);
	};

	const render_with_skeleton = renderer => {
		if (!renderer?.render)
			return;

		if (character.bone_matrices && renderer.applyExternalBoneMatrices)
			renderer.applyExternalBoneMatrices(character.bone_matrices);

		if (character.model_matrix)
			renderer.setTransformMatrix(character.model_matrix);

		render(renderer);
	};

	for (const entry of equipment?.values() ?? []) {
		for (const { renderer, attachment_id, is_collection_style } of entry?.renderers ?? []) {
			// such as backpacks
			if (is_collection_style) {
				render_with_skeleton(renderer);
				continue;
			}

			if (!renderer?.render)
				continue;

			const transform = attachment_id !== undefined ? character.getAttachmentTransform?.(attachment_id) : null;
			if (transform)
				renderer.setTransformMatrix(transform);

			render(renderer);
		}
	}

	for (const entry of collections?.values() ?? []) {
		for (const renderer of entry?.renderers ?? [])
			render_with_skeleton(renderer);
	}

	// such as horns of demon hunters, and parts of dracthyr and mechagnomes
	for (const entry of skinned?.values() ?? [])
		render_with_skeleton(entry?.renderer);
};

module.exports = { update_hand_grip, render_worn_models };
