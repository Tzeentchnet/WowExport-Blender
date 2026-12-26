/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// Skips what is outside of the view. Matrices are column-major. Boxes are [min x, y, z, max x, y, z].

/**
 * Get the planes around what a camera sees: left, right, bottom, top, near and far. They have
 * four values each and point inwards, so the distance to a point is positive if it is visible.
 * @param {Float32Array} out 24 values
 * @param {Float32Array} view
 * @param {Float32Array} proj
 * @returns {Float32Array} out
 */
const get_frustum_planes = (out, view, proj) => {
	for (let i = 0; i < 6; i++) {
		const axis = i >> 1;
		const sign = i % 2 === 0 ? 1 : -1;
		const ofs = i * 4;

		for (let j = 0; j < 4; j++) {
			let value = 0;
			for (let k = 0; k < 4; k++)
				value += (proj[k * 4 + 3] + sign * proj[k * 4 + axis]) * view[j * 4 + k];

			out[ofs + j] = value;
		}

		const length = Math.hypot(out[ofs], out[ofs + 1], out[ofs + 2]);
		for (let j = 0; j < 4; j++)
			out[ofs + j] /= length;
	}

	return out;
};

/**
 * Move planes into the space of a model, to compare them with boxes that are not transformed.
 * @param {Float32Array} out 24 values
 * @param {Float32Array} planes
 * @param {Float32Array} matrix from the space of the model to that of the planes
 * @returns {Float32Array} out
 */
const get_local_planes = (out, planes, matrix) => {
	for (let i = 0; i < 24; i += 4) {
		const x = planes[i], y = planes[i + 1], z = planes[i + 2];

		out[i] = x * matrix[0] + y * matrix[1] + z * matrix[2];
		out[i + 1] = x * matrix[4] + y * matrix[5] + z * matrix[6];
		out[i + 2] = x * matrix[8] + y * matrix[9] + z * matrix[10];
		out[i + 3] = x * matrix[12] + y * matrix[13] + z * matrix[14] + planes[i + 3];
	}

	return out;
};

/**
 * @param {Float32Array} planes
 * @param {number[]|Float32Array} boxes
 * @param {number} [ofs] of the box to check
 * @returns {boolean} false if the box is entirely outside.
 */
const is_box_visible = (planes, boxes, ofs = 0) => {
	for (let i = 0; i < 24; i += 4) {
		const x = planes[i], y = planes[i + 1], z = planes[i + 2];

		if (x * boxes[ofs + (x >= 0 ? 3 : 0)] + y * boxes[ofs + (y >= 0 ? 4 : 1)] + z * boxes[ofs + (z >= 0 ? 5 : 2)] + planes[i + 3] < 0)
			return false;
	}

	return true;
};

/**
 * @param {Float32Array} planes
 * @param {Float32Array} spheres x, y, z and radius of each
 * @param {number} ofs
 * @returns {boolean} false if the sphere is entirely outside.
 */
const is_sphere_visible = (planes, spheres, ofs) => {
	const x = spheres[ofs], y = spheres[ofs + 1], z = spheres[ofs + 2], radius = spheres[ofs + 3];

	for (let i = 0; i < 24; i += 4) {
		if (planes[i] * x + planes[i + 1] * y + planes[i + 2] * z + planes[i + 3] < -radius)
			return false;
	}

	return true;
};

/**
 * Get the box around vertices.
 * @param {number[]|Float32Array} vertices x, y and z of each
 * @returns {number[]}
 */
const get_vertex_box = (vertices) => {
	const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];

	for (let i = 0; i < vertices.length; i++) {
		const axis = i % 3;
		box[axis] = Math.min(box[axis], vertices[i]);
		box[axis + 3] = Math.max(box[axis + 3], vertices[i]);
	}

	return box;
};

/**
 * Get the sphere around a box.
 * @param {number[]} box
 * @param {number} [margin] factor for the radius
 * @returns {number[]} x, y, z and radius
 */
const get_box_sphere = (box, margin = 1) => [
	(box[0] + box[3]) / 2,
	(box[1] + box[4]) / 2,
	(box[2] + box[5]) / 2,
	Math.hypot(box[3] - box[0], box[4] - box[1], box[5] - box[2]) / 2 * margin
];

/**
 * Transform a sphere with a matrix, which must scale all axes alike.
 * @param {Float32Array} out where to add the x, y, z and radius
 * @param {number} ofs
 * @param {number[]} sphere
 * @param {Float32Array} matrix
 */
const set_world_sphere = (out, ofs, sphere, matrix) => {
	const x = sphere[0], y = sphere[1], z = sphere[2];

	out[ofs] = matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12];
	out[ofs + 1] = matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13];
	out[ofs + 2] = matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14];
	out[ofs + 3] = sphere[3] * Math.sqrt(matrix[0] * matrix[0] + matrix[1] * matrix[1] + matrix[2] * matrix[2]);
};

module.exports = { get_frustum_planes, get_local_planes, is_box_visible, is_sphere_visible, get_vertex_box, get_box_sphere, set_world_sphere };
