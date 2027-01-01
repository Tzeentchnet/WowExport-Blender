/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

const RAD_TO_DEG = 180 / Math.PI;

/**
 * Get a position of the map viewer as one of the game, where X is north, Y is west and Z is up.
 * @param {ArrayLike<number>} position
 * @returns {number[]}
 */
const get_game_position = ([x, y, z]) => [z, x, y];

/**
 * Get where an object of a map is, and how it is turned and scaled, with the axes of the game.
 * @param {Float32Array} matrix - Of the object in the map viewer
 * @param {{ min: number[], max: number[] }} bounding_box - Of its model
 * @returns {{ position: number[], rotation: number[], orientation: number, scale: number, size: number[] }}
 * rotation is in degrees around X, Y and Z, and applied in this order. orientation is the one around
 * Z in radians. size is in yards, and that of the object as if it was not rotated.
 */
const get_object_details = (matrix, { min, max }) => {
	const scale = Math.hypot(matrix[0], matrix[1], matrix[2]);

	// where the axes of the model point to in the game. Models are loaded with X, Z and -Y.
	const get_axis = (column, sign) => get_game_position(matrix.slice(column * 4, column * 4 + 3)).map(value => value * sign / scale);
	const [x_axis, y_axis, z_axis] = [get_axis(0, 1), get_axis(2, -1), get_axis(1, 1)];

	const around_z = Math.atan2(x_axis[1], x_axis[0]);
	const rotation = [
		Math.atan2(y_axis[2], z_axis[2]),
		Math.asin(Math.max(-1, Math.min(1, -x_axis[2]))),
		around_z
	];

	return {
		position: get_game_position(matrix.slice(12, 15)),
		rotation: rotation.map(angle => angle * RAD_TO_DEG),
		orientation: (around_z + 2 * Math.PI) % (2 * Math.PI),
		scale,
		size: [0, 2, 1].map(axis => (max[axis] - min[axis]) * scale)
	};
};

const format_vector = (values, digits, unit = '') => ['X', 'Y', 'Z'].map((axis, i) => axis + ': ' + format_number(values[i], digits) + unit).join(' ');

// rounding can result in -0, which looks like a mistake
const format_number = (value, digits) => (Number(value.toFixed(digits)) + 0).toFixed(digits);

/**
 * Describe where an object of a map is, see get_object_details().
 * @param {Float32Array} matrix
 * @param {{ min: number[], max: number[] }} bounding_box
 * @returns {Array<{ label: string, value: string }>}
 */
const describe_object = (matrix, bounding_box) => {
	const { position, rotation, orientation, scale, size } = get_object_details(matrix, bounding_box);

	return [
		{ label: 'Position', value: format_vector(position, 2) },
		{ label: 'Rotation', value: format_vector(rotation, 1, '°') + ' (orientation ' + format_number(orientation, 3) + ')' },
		{ label: 'Scale', value: format_number(scale, 3) },
		{ label: 'Size', value: size.map(value => format_number(value, 2)).join(' × ') + ' yards' }
	];
};

module.exports = { get_game_position, get_object_details, describe_object, format_vector };
