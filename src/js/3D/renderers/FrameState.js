/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

/**
 * Finds out if a frame would look any different from the last one, as drawing the same picture 60
 * times a second keeps the graphics card and a part of the processor busy.
 *
 * Every value that a frame depends on has to be added each time, in the same order. They are
 * compared instead of having whoever changes them ask for a new frame, since many parts of the
 * app change models directly.
 */
class FrameState {
	constructor() {
		this._values = [];
		this.reset();
	}

	/**
	 * Forget the last frame, so that the next one is always different.
	 */
	reset() {
		this._values.length = 0;
		this._count = 0;
		this._is_changed = true;
	}

	/**
	 * @param {any} value - objects are only the same if they are the same instance
	 */
	add(value) {
		if (this._values[this._count] !== value) {
			this._values[this._count] = value;
			this._is_changed = true;
		}

		this._count++;
	}

	/**
	 * @param {ArrayLike<any>} [values]
	 */
	add_all(values) {
		const length = values?.length ?? 0;
		this.add(length);

		for (let i = 0; i < length; i++)
			this.add(values[i]);
	}

	/**
	 * Add what the picture of a model depends on. Has to include everything that render() of any
	 * renderer uses and that can change after loading it.
	 * @param {object} [renderer] - any of those for previews
	 */
	add_renderer(renderer) {
		this.add(renderer);
		if (!renderer)
			return;

		this.add(renderer.shader?.program);
		this.add(renderer.replaceable_textures);
		this.add_all(renderer.model_matrix);
		this.add_all(renderer.bone_matrices);
		this.add_all(renderer.node_matrices);

		this.add_all(renderer.effects?.tints);
		this.add_all(renderer.effects?.tex_weights);
		this.add_all(renderer.effects?.tex_matrices);

		for (const [index, texture] of renderer.textures ?? []) {
			this.add(index);
			this.add(texture);
		}

		for (const list of [renderer.draw_calls, renderer.groups, renderer.doodadSets]) {
			this.add(list?.length);

			for (const entry of list ?? []) {
				this.add(entry);
				this.add(entry?.visible);
			}
		}

		// objects in buildings
		for (const doodad_renderer of renderer.m2_renderers?.values() ?? [])
			this.add_renderer(doodad_renderer);
	}

	/**
	 * Add models which are part of another one, see worn-models.js.
	 * @param {object} models - what render_worn_models() gets
	 */
	add_worn_models({ equipment, collections, skinned }) {
		for (const models of [equipment, collections]) {
			for (const [slot, entry] of models ?? []) {
				this.add(slot);

				for (const worn of entry?.renderers ?? []) {
					this.add(worn?.attachment_id);
					this.add(worn?.is_collection_style);
					this.add_renderer(worn?.renderer ?? worn);
				}
			}
		}

		for (const entry of skinned?.values() ?? [])
			this.add_renderer(entry?.renderer);
	}

	/**
	 * Has to be called after adding everything.
	 * @returns {boolean} if anything is not the same as the last time
	 */
	finish() {
		const is_changed = this._is_changed || this._count !== this._values.length;

		this._values.length = this._count;
		this._count = 0;
		this._is_changed = false;

		return is_changed;
	}
}

module.exports = FrameState;
