/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
/**
 * Where the bones of a model put everything that belongs to them, while they have a certain pose.
 */
class BonePose {
	/**
	 * @param {Array<{ pivot: number[], parentBone: number }>} bones
	 * @param {function(object, number): { translation?: number[], rotation?: number[], scale?: number[], axes?: number[][] }} get_pose - Called
	 * with each bone and its index, for what differs from its rest pose. Rotations are quaternions with their real part last.
	 * Three rows of axes can be used in place of rotation and scale.
	 */
	constructor(bones, get_pose) {
		this.bones = bones;
		this._get_pose = get_pose;
		this._matrices = new Map();
	}

	/**
	 * Move a position at rest to where it is in the pose.
	 * @param {number} index - Of the bone that it belongs to
	 * @param {ArrayLike<number>} position
	 * @returns {number[]}
	 */
	get_position(index, [x, y, z]) {
		const m = this.get_matrix(index);
		return [
			m[0] * x + m[1] * y + m[2] * z + m[3],
			m[4] * x + m[5] * y + m[6] * z + m[7],
			m[8] * x + m[9] * y + m[10] * z + m[11]
		];
	}

	/**
	 * @param {number} index
	 * @returns {number[]} three rows with four numbers each
	 */
	get_matrix(index) {
		let matrix = this._matrices.get(index);
		if (matrix === undefined) {
			const bone = this.bones[index];
			const local = get_local_matrix(bone.pivot, this._get_pose(bone, index));
			matrix = this.bones[bone.parentBone] === undefined ? local : multiply(this.get_matrix(bone.parentBone), local);
			this._matrices.set(index, matrix);
		}

		return matrix;
	}
}

/**
 * Get the matrix of a bone without those that it belongs to.
 * @param {number[]} pivot - What it turns and scales around
 * @param {{ translation?: number[], rotation?: number[], scale?: number[], axes?: number[][] }} pose
 * @returns {number[]}
 */
const get_local_matrix = (pivot, { translation = [0, 0, 0], rotation = [0, 0, 0, 1], scale = [1, 1, 1], axes = get_axes(rotation) }) => {
	return axes.flatMap((row, i) => {
		const scaled = row.map((value, axis) => value * scale[axis]);
		return [...scaled, pivot[i] + translation[i] - scaled.reduce((sum, value, axis) => sum + value * pivot[axis], 0)];
	});
};

const get_axes = ([x, y, z, w]) => [
	[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
	[2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
	[2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]
];

const multiply = (a, b) => {
	const result = new Array(12);
	for (let row = 0; row < 12; row += 4) {
		for (let column = 0; column < 4; column++)
			result[row + column] = a[row] * b[column] + a[row + 1] * b[column + 4] + a[row + 2] * b[column + 8] + (column === 3 ? a[row + 3] : 0);
	}

	return result;
};

module.exports = BonePose;
