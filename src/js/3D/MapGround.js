/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// What someone stands on at a position of a map, which is either terrain or a building. Positions are those of
// the game: X increases towards the north, Y towards the west and Z is the height.
const constants = require('../constants');
const { get_placement_matrix } = require('./Transforms');

const CELLS = 8;
const CELL_SIZE = constants.GAME.TILE_SIZE / 16 / CELLS;

const FLAG_DETAILED_HOLES = 0x10000;

// positions can be slightly below the ground that they are meant to be on.
const MAX_DEPTH = 2;

const is_hole = ({ flags, holesHighRes, holesLowRes }, row, column) => {
	if ((flags & FLAG_DETAILED_HOLES) !== 0)
		return (holesHighRes[row] >> column & 1) === 1;

	return (holesLowRes >> (Math.floor(row / 2) * 4 + Math.floor(column / 2)) & 1) === 1;
};

/**
 * Get how high the terrain is at a position.
 * @param {object} chunk - Of ADTLoader, which has to be at this position
 * @param {number[]} position
 * @returns {number|undefined} undefined if there is a hole, such as at the entrance of a cave
 */
const get_terrain_height = (chunk, [x, y]) => {
	const south = (chunk.position[0] - x) / CELL_SIZE;
	const east = (chunk.position[1] - y) / CELL_SIZE;
	const [row, column] = [south, east].map(distance => Math.min(Math.max(Math.floor(distance), 0), CELLS - 1));
	if (is_hole(chunk, row, column))
		return undefined;

	// each square has a vertex in the middle, which its four triangles share.
	const get_corner = (down, right) => chunk.vertices[(row + down) * 17 + column + right];
	const middle = chunk.vertices[row * 17 + 9 + column];
	const [down, right] = [south - row - 0.5, east - column - 0.5];

	const is_side = Math.abs(right) > Math.abs(down);
	const [across, along] = is_side ? [Math.abs(right), down] : [Math.abs(down), right];
	const [first, second] = is_side
		? [get_corner(0, right > 0 ? 1 : 0), get_corner(1, right > 0 ? 1 : 0)]
		: [get_corner(down > 0 ? 1 : 0, 0), get_corner(down > 0 ? 1 : 0, 1)];

	return chunk.position[2] + middle * (1 - 2 * across) + first * (across - along) + second * (across + along);
};

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const subtract = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/**
 * Get how far away a triangle is in a direction.
 * @returns {number} in lengths of the direction, Infinity if it is not there
 */
const get_triangle_distance = (origin, direction, a, b, c) => {
	const [side_1, side_2] = [subtract(b, a), subtract(c, a)];
	const normal = cross(direction, side_2);
	const determinant = dot(side_1, normal);
	if (Math.abs(determinant) < 1e-9)
		return Infinity;

	const offset = subtract(origin, a);
	const u = dot(offset, normal) / determinant;
	if (u < 0 || u > 1)
		return Infinity;

	const other_normal = cross(offset, side_1);
	const v = dot(direction, other_normal) / determinant;
	const distance = dot(side_2, other_normal) / determinant;
	return v < 0 || u + v > 1 || distance < 0 ? Infinity : distance;
};

const is_box_in_direction = (origin, direction, { min, max }) => {
	let [near, far] = [0, Infinity];
	for (let axis = 0; axis < 3; axis++) {
		if (Math.abs(direction[axis]) < 1e-9) {
			if (origin[axis] < min[axis] || origin[axis] > max[axis])
				return false;

			continue;
		}

		const ends = [min, max].map(corner => (corner[axis] - origin[axis]) / direction[axis]);
		near = Math.max(near, Math.min(...ends));
		far = Math.min(far, Math.max(...ends));
	}

	return near <= far;
};

/**
 * A building which stands on a map.
 */
class MapBuilding {
	/**
	 * @param {object} placement - One of the worldModels of ADTLoader
	 * @param {WMOLoader} wmo - Has to be loaded
	 */
	constructor({ position, rotation, scale }, wmo) {
		this.wmo = wmo;
		this.scale = (scale || 1024) / 1024;
		this.matrix = get_placement_matrix(position, rotation, scale || 1024);

		// the loader changes the axes of vertices, but not those of bounds.
		this.boxes = (wmo.groupInfo ?? []).map(({ boundingBox1: a, boundingBox2: b }) => ({
			min: [Math.min(a[0], b[0]), Math.min(a[2], b[2]), Math.min(-a[1], -b[1])],
			max: [Math.max(a[0], b[0]), Math.max(a[2], b[2]), Math.max(-a[1], -b[1])]
		}));
	}

	_to_local_direction([x, y, z]) {
		return [0, 4, 8].map(column => dot(this.matrix.subarray(column, column + 3), [y, z, x]) / this.scale ** 2);
	}

	_to_local([x, y, z]) {
		return this._to_local_direction([x - this.matrix[14], y - this.matrix[12], z - this.matrix[13]]);
	}

	/**
	 * Get the groups which are at least partly inside of a radius. Everything above and below a position
	 * without a height counts as being next to it.
	 * @param {number[]} position
	 * @param {number} radius
	 * @returns {number[]} their indexes
	 */
	get_groups_around([x, y, z], radius) {
		const point = this._to_local([x, y, z ?? this.matrix[13]]);
		const get_distance = ({ min, max }, axis) => axis === 1 && z === undefined ? 0 : Math.max(min[axis] - point[axis], point[axis] - max[axis], 0);
		return [...this.boxes.keys()].filter(index => Math.hypot(...point.map((_, axis) => get_distance(this.boxes[index], axis))) * this.scale <= radius);
	}

	/**
	 * Find the floor below a position.
	 * @param {number[]} position - With a height
	 * @returns {Promise<{ height: number, group: number }|undefined>} group is its index
	 */
	async find_floor([x, y, z]) {
		const origin = this._to_local([x, y, z + MAX_DEPTH]);
		const down = this._to_local_direction([0, 0, -1]);
		let nearest = Infinity, nearest_group;

		for (const [index, box] of this.boxes.entries()) {
			if (!is_box_in_direction(origin, down, box))
				continue;

			const { vertices = [], indices = [] } = await this.wmo.getGroup(index);
			const get_vertex = i => vertices.slice(indices[i] * 3, indices[i] * 3 + 3);
			for (let i = 0; i < indices.length; i += 3) {
				const distance = get_triangle_distance(origin, down, get_vertex(i), get_vertex(i + 1), get_vertex(i + 2));
				if (distance < nearest)
					[nearest, nearest_group] = [distance, index];
			}
		}

		return nearest_group === undefined ? undefined : { height: z + MAX_DEPTH - nearest, group: nearest_group };
	}
}

module.exports = { MAX_DEPTH, get_terrain_height, MapBuilding };
