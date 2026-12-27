/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const core = require('../core');

/** How long a yard is in each of the units. */
const UNITS = { yards: 1, metres: 0.9144 };

/** How far each front is turned around the vertical axis, in steps of 90° counterclockwise. */
const FRONTS = { '+X': 0, '+Y': 1, '-Y': -1 };

/** What the game uses, and all files which are not converted. */
const GAME_UNITS = 'yards';
const GAME_FRONT = '+X';

/**
 * Converts from yards and models which face +X to the units and front that files are exported with.
 *
 * Fronts are named after the axes in Blender, where Z is up. Everything here is like in glTF, where Y is up
 * and -Z is what Blender has as +Y. As models are only turned by 90°, this swaps axes without losing accuracy.
 */
class ExportSpace {
	/**
	 * @param {string} [units]
	 * @param {string} [front]
	 */
	constructor(units = GAME_UNITS, front = GAME_FRONT) {
		this.units = units;
		this.front = front;
		this.scale = UNITS[units];
		this.turn = FRONTS[front];
		this.is_default = this.scale === 1 && this.turn === 0;
	}

	/**
	 * Get what the settings are at the moment.
	 * @returns {ExportSpace}
	 */
	static from_settings() {
		return new ExportSpace(core.config.exportUnits, core.config.exportFront);
	}

	/**
	 * Convert something that is measured in yards, such as a distance or a speed.
	 * @param {number|number[]|undefined} value
	 * @returns {number|number[]|undefined}
	 */
	length(value) {
		if (this.scale === 1 || value === undefined)
			return value;

		// files have 32-bit numbers, and some also say what the smallest and largest of them are.
		return Array.isArray(value) ? value.map(entry => this.length(entry)) : Math.fround(value * this.scale);
	}

	/**
	 * @param {number[]} direction
	 * @returns {number[]}
	 */
	direction(direction) {
		if (this.turn === 0)
			return direction;

		const [x, y, z] = direction;
		return [z * this.turn, y, -x * this.turn];
	}

	/**
	 * @param {number[]} position
	 * @returns {number[]}
	 */
	position(position) {
		return this.length(Array.from(this.direction(position)));
	}

	/**
	 * Convert how something is turned relative to its own rest pose, which has the axes of the file.
	 * @param {number[]} rotation - Quaternion with its real part last.
	 * @returns {number[]}
	 */
	rotation(rotation) {
		return this.turn === 0 ? rotation : [...this.direction(rotation), rotation[3]];
	}

	/**
	 * Convert how much something is scaled along each of its axes.
	 * @param {number[]} scale
	 * @returns {number[]}
	 */
	axis_scale(scale) {
		return this.turn === 0 ? scale : [scale[2], scale[1], scale[0]];
	}

	/**
	 * Get the rotation of something that keeps the axes of the game.
	 * @returns {number[]|undefined} undefined if they are the same
	 */
	get_game_axes() {
		return this.turn === 0 ? undefined : [0, Math.SQRT1_2 * this.turn, 0, Math.SQRT1_2];
	}

	/**
	 * Convert the positions of vertices.
	 * @param {ArrayLike<number>} positions - Three numbers for each.
	 * @returns {ArrayLike<number>}
	 */
	positions(positions) {
		return this.is_default ? positions : this._convert(positions, this.scale);
	}

	/**
	 * Convert the normals of vertices.
	 * @param {ArrayLike<number>} normals - Three numbers for each.
	 * @returns {ArrayLike<number>}
	 */
	normals(normals) {
		return this.turn === 0 ? normals : this._convert(normals, 1);
	}

	/**
	 * @private
	 * @param {ArrayLike<number>} vectors
	 * @param {number} scale
	 * @returns {Float32Array}
	 */
	_convert(vectors, scale) {
		const result = new Float32Array(vectors.length);
		for (let i = 0; i < vectors.length; i += 3) {
			const [x, y, z] = this.direction([vectors[i], vectors[i + 1], vectors[i + 2]]);
			result[i] = x * scale;
			result[i + 1] = y * scale;
			result[i + 2] = z * scale;
		}

		return result;
	}
}

module.exports = { ExportSpace, UNITS, FRONTS, GAME_UNITS, GAME_FRONT };
