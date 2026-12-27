/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const core = require('../core');
const recorder = require('../export-recorder');
const { suggest } = require('../api/search');
const AnimMapper = require('./AnimMapper');
const { NO_GLOBAL_SEQUENCE, resolve_animation_alias } = require('./loaders/M2Generics');

const TRACKS = ['translation', 'rotation', 'scale'];

/**
 * Get the name of an animation, which is the same as in Blender. If there are several with the same
 * name, all but the first have their number at the end, such as Stand_1.
 * @param {{ id: number, variationIndex: number }} animation
 * @returns {string}
 */
const get_animation_name = ({ id, variationIndex }) => AnimMapper.get_anim_name(id) + (variationIndex > 0 ? '_' + variationIndex : '');

/**
 * Find an animation by its name.
 * @param {Array<{ id: number, variationIndex: number }>} animations
 * @param {string} name
 * @returns {number} its index, or -1
 */
const find_animation = (animations, name) => {
	const wanted = name.trim().toLowerCase();
	const index = animations.findIndex(animation => get_animation_name(animation).toLowerCase() === wanted);
	if (index !== -1)
		return index;

	// a few models have Stand_1, but no Stand.
	const others = [...animations.keys()].filter(i => AnimMapper.get_anim_name(animations[i].id).toLowerCase() === wanted);
	return others.length === 0 ? -1 : others.reduce((a, b) => animations[b].variationIndex < animations[a].variationIndex ? b : a);
};

/**
 * Some of the animations of a model, for exports which do not need all of them.
 */
class AnimationSelection {
	static get_animation_name = get_animation_name;

	/**
	 * @param {Array} animations - All animations of the model or its skeleton.
	 * @param {Array<{ name: string, as?: string }>} wanted - Those to include, with the name to give them.
	 */
	constructor(animations, wanted) {
		this.stand = Math.max(animations.findIndex(e => e.id === 0 && e.variationIndex === 0), 0);
		this.chosen = [];

		for (const { name, as } of wanted) {
			const index = find_animation(animations, name);
			if (index !== -1) {
				// two names can lead to the same one, see find_animation().
				if (!this.chosen.some(e => e.index === index))
					this.chosen.push({ index, name, as });

				continue;
			}

			const similar = suggest(new Set(animations.map(get_animation_name)), name);
			recorder.warn('This model has no animation %s%s.', name, similar.length > 0 ? ', but it has ' + similar.join(', ') : '');
		}

		/** Animations to load. The first has the scale of bones which others do not scale, and surfaces look like in Stand. */
		this.required = new Set([0, this.stand, ...this.chosen.map(({ index }) => index)]);
	}

	/**
	 * Get the animations that were chosen for the current export.
	 * @param {Array} animations - All animations of the model or its skeleton.
	 * @returns {AnimationSelection|null} null if all of them are included, or none.
	 */
	static from_settings(animations) {
		const { modelsExportAnimations, modelsExportAnimationList: list } = core.config;
		return modelsExportAnimations && list ? new AnimationSelection(animations, list) : null;
	}

	/**
	 * Get the animations to load from the skeleton which replaces some of this one.
	 * @param {Array} animations - All animations of this model or skeleton.
	 * @param {Array} others - Those of the other skeleton.
	 * @returns {Set<number>}
	 */
	get_required_of(animations, others) {
		const wanted = [...this.required].map(index => animations[index]);
		const is_wanted = ({ id, variationIndex }) => wanted.some(e => e?.id === id && e.variationIndex === variationIndex);
		return new Set([0, ...[...others.keys()].filter(i => is_wanted(others[i]))]);
	}

	/**
	 * Reduce a model to the chosen animations, in the order they were chosen in.
	 * @param {object} model
	 * @param {Array} model.animations
	 * @param {Array} model.bones
	 * @param {Array<object[]>} model.events - Of each animation.
	 * @param {{ get_source: function }} model.surface_model - See SurfaceTracks.addModel().
	 * @returns {object} The same, without changing what it was made from.
	 */
	apply({ animations, bones, events, surface_model }) {
		const has_keyframes = index => bones.some(bone => TRACKS.some(name =>
			bone[name].globalSeq === NO_GLOBAL_SEQUENCE && bone[name].timestamps[index]?.length > 0));

		// Aliases are only written with keyframes of their own, as they would otherwise be there twice.
		// Someone who asks for one needs those of the animation that it stands for.
		const sources = this.chosen.map(({ index }) => has_keyframes(index) ? index : resolve_animation_alias(animations, index));

		const reduce_track = (track) => track.globalSeq !== NO_GLOBAL_SEQUENCE ? track : {
			...track,
			timestamps: sources.map(i => track.timestamps[i] ?? []),
			values: sources.map(i => track.values[i] ?? [])
		};

		return {
			animations: this.chosen.map(({ index, as }, i) => ({ ...animations[index], flags: animations[sources[i]].flags, export_name: as })),
			bones: bones.map(bone => ({
				...bone,
				translation: reduce_track(bone.translation),
				rotation: reduce_track(bone.rotation),
				scale: { ...reduce_track(bone.scale), default_value: bone.scale.values[0]?.[0] ?? [1, 1, 1] }
			})),
			events: sources.map(i => events[i]),
			surface_model: {
				animations: sources.map(i => animations[i]),
				get_source: i => surface_model.get_source(sources[i]),
				still_source: surface_model.get_source(this.stand)
			}
		};
	}

	/**
	 * Warn about animations which are part of the model, but do nothing.
	 * @param {number[]} indices - Of those which were chosen.
	 */
	warn_about_empty(indices) {
		if (indices.length > 0)
			recorder.warn('Animations which do not move anything in this model were left out: %s.', indices.map(index => this.chosen[index].name).join(', '));
	}
}

module.exports = AnimationSelection;
