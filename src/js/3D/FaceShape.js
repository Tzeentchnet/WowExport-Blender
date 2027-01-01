/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const BonePose = require('./BonePose');

// where loaded models have the axes of the game, and which of them are flipped
const AXES = [0, 2, 1];
const SIGNS = [1, 1, -1];

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
const EPSILON = 1e-7;

/**
 * Get what a .bone file changes about a bone, in the axes of loaded models.
 *
 * Most models also have the shapes as variations of the animation FacePose (808), where some
 * bones turn around another axis. The matrices are still used as they are, as the game has no
 * way to know about this.
 * @param {number[][]} matrix - Rows are the axes of the bone, and the last one is where it moves to
 * @returns {{ translation: number[], axes: number[][] }}
 */
const convert_offset = (matrix) => ({
	translation: AXES.map((axis, i) => SIGNS[i] * matrix[3][axis]),
	axes: AXES.map((row, i) => AXES.map((column, j) => SIGNS[i] * SIGNS[j] * matrix[column][row]))
});

/**
 * The shape of a face from a .bone file. It moves, turns and scales bones which only faces have.
 *
 * This changes the model itself and not its pose, as animations of the face are relative to it.
 * Exports would otherwise need the shape in each of their animations.
 */
class FaceShape {
	/**
	 * @param {number} file_data_id - Of the .bone file
	 * @param {Array<{ pivot: number[], parentBone: number }>} bones - Of the character
	 * @param {{ boneIDs: number[], boneOffsetMatrices: number[][][] }} file
	 */
	constructor(file_data_id, bones, { boneIDs, boneOffsetMatrices }) {
		this.file_data_id = file_data_id;

		const offsets = new Map(boneIDs.map((index, i) => [index, convert_offset(boneOffsetMatrices[i])]));
		const pose = new BonePose(bones, (bone, index) => offsets.get(index) ?? {});

		// null for bones which stay as they are. Files list many of these.
		this._matrices = bones.map((bone, index) => {
			const matrix = pose.get_matrix(index);
			return matrix.some((value, i) => Math.abs(value - IDENTITY[i]) > EPSILON) ? matrix : null;
		});
	}

	/**
	 * Get the vertices and normals of a model with this shape.
	 * @param {{ vertices: number[], normals: number[], boneIndices: number[], boneWeights: number[] }} model
	 * @param {Int16Array|null} [bone_remap_table] - Bones of the character, for other models that share its skeleton
	 * @returns {{ vertices: number[], normals: number[] }}
	 */
	apply({ vertices, normals, boneIndices, boneWeights }, bone_remap_table = null) {
		const shaped = { vertices: Array.from(vertices), normals: Array.from(normals) };

		for (let i = 0; i < boneIndices.length; i++) {
			const index = bone_remap_table?.[boneIndices[i]] ?? boneIndices[i];
			const matrix = this._matrices[index] ?? null;
			if (matrix === null || boneWeights[i] === 0)
				continue;

			// only what differs is added, so that everything else is exactly the same as before.
			const weight = boneWeights[i] / 255;
			const ofs = (i >> 2) * 3;

			for (let axis = 0; axis < 3; axis++) {
				const [x, y, z, move] = matrix.slice(axis * 4, axis * 4 + 4);
				const get_turned = (values) => x * values[ofs] + y * values[ofs + 1] + z * values[ofs + 2];

				shaped.vertices[ofs + axis] += weight * (get_turned(vertices) + move - vertices[ofs + axis]);
				shaped.normals[ofs + axis] += weight * (get_turned(normals) - normals[ofs + axis]);
			}
		}

		for (let i = 0; i < normals.length; i += 3) {
			const [x, y, z] = shaped.normals.slice(i, i + 3);
			const length = Math.hypot(x, y, z);
			if (length === 0 || (x === normals[i] && y === normals[i + 1] && z === normals[i + 2]))
				continue;

			for (let axis = 0; axis < 3; axis++)
				shaped.normals[i + axis] /= length;
		}

		return shaped;
	}
}

module.exports = FaceShape;
