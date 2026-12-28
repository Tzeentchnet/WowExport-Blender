/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

const constants = require('../constants');

const DEG_TO_RAD = Math.PI / 180;
const MAP_COORD_BASE = constants.GAME.MAP_COORD_BASE;

// Matrices have 16 values and are column-major, quaternions are [x, y, z, w].

// copy this before changing it, as everything uses the same one
const IDENTITY_MAT4 = new Float32Array([
	1, 0, 0, 0,
	0, 1, 0, 0,
	0, 0, 1, 0,
	0, 0, 0, 1
]);

/**
 * multiply two 4x4 matrices (column-major): out = a * b
 * @param {Float32Array} out
 * @param {Float32Array} a
 * @param {Float32Array} b
 */
function mat4_multiply(out, a, b) {
	const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
	const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
	const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
	const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];

	let b0 = b[0], b1 = b[1], b2 = b[2], b3 = b[3];
	out[0] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
	out[1] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
	out[2] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
	out[3] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

	b0 = b[4]; b1 = b[5]; b2 = b[6]; b3 = b[7];
	out[4] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
	out[5] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
	out[6] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
	out[7] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

	b0 = b[8]; b1 = b[9]; b2 = b[10]; b3 = b[11];
	out[8] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
	out[9] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
	out[10] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
	out[11] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

	b0 = b[12]; b1 = b[13]; b2 = b[14]; b3 = b[15];
	out[12] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
	out[13] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
	out[14] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
	out[15] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;
}

/**
 * set matrix to translation
 * @param {Float32Array} out
 * @param {number} x
 * @param {number} y
 * @param {number} z
 */
function mat4_from_translation(out, x, y, z) {
	out[0] = 1; out[1] = 0; out[2] = 0; out[3] = 0;
	out[4] = 0; out[5] = 1; out[6] = 0; out[7] = 0;
	out[8] = 0; out[9] = 0; out[10] = 1; out[11] = 0;
	out[12] = x; out[13] = y; out[14] = z; out[15] = 1;
}

/**
 * set matrix from quaternion (x, y, z, w)
 * @param {Float32Array} out
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @param {number} w
 */
function mat4_from_quat(out, x, y, z, w) {
	const x2 = x + x, y2 = y + y, z2 = z + z;
	const xx = x * x2, xy = x * y2, xz = x * z2;
	const yy = y * y2, yz = y * z2, zz = z * z2;
	const wx = w * x2, wy = w * y2, wz = w * z2;

	out[0] = 1 - (yy + zz);
	out[1] = xy + wz;
	out[2] = xz - wy;
	out[3] = 0;

	out[4] = xy - wz;
	out[5] = 1 - (xx + zz);
	out[6] = yz + wx;
	out[7] = 0;

	out[8] = xz + wy;
	out[9] = yz - wx;
	out[10] = 1 - (xx + yy);
	out[11] = 0;

	out[12] = 0;
	out[13] = 0;
	out[14] = 0;
	out[15] = 1;
}

/**
 * set matrix to scale
 * @param {Float32Array} out
 * @param {number} x
 * @param {number} y
 * @param {number} z
 */
function mat4_from_scale(out, x, y, z) {
	out[0] = x; out[1] = 0; out[2] = 0; out[3] = 0;
	out[4] = 0; out[5] = y; out[6] = 0; out[7] = 0;
	out[8] = 0; out[9] = 0; out[10] = z; out[11] = 0;
	out[12] = 0; out[13] = 0; out[14] = 0; out[15] = 1;
}

/**
 * copy matrix
 * @param {Float32Array} out
 * @param {Float32Array} src
 */
function mat4_copy(out, src) {
	out.set(src);
}

/**
 * build model matrix from position, quaternion rotation, and scale (TRS order)
 * quaternion format: [x, y, z, w]
 * @param {Float32Array} out
 * @param {number[]} position - [x, y, z]
 * @param {number[]} quat - [x, y, z, w]
 * @param {number[]} scale - [x, y, z]
 */
function mat4_from_quat_trs(out, position, quat, scale) {
	const [px, py, pz] = position;
	const [qx, qy, qz, qw] = quat;
	const [sx, sy, sz] = scale;

	// rotation from quaternion
	const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
	const xx = qx * x2, xy = qx * y2, xz = qx * z2;
	const yy = qy * y2, yz = qy * z2, zz = qz * z2;
	const wx = qw * x2, wy = qw * y2, wz = qw * z2;

	// column 0 (scaled)
	out[0] = (1 - (yy + zz)) * sx;
	out[1] = (xy + wz) * sx;
	out[2] = (xz - wy) * sx;
	out[3] = 0;

	// column 1 (scaled)
	out[4] = (xy - wz) * sy;
	out[5] = (1 - (xx + zz)) * sy;
	out[6] = (yz + wx) * sy;
	out[7] = 0;

	// column 2 (scaled)
	out[8] = (xz + wy) * sz;
	out[9] = (yz - wx) * sz;
	out[10] = (1 - (xx + yy)) * sz;
	out[11] = 0;

	// column 3 (translation)
	out[12] = px;
	out[13] = py;
	out[14] = pz;
	out[15] = 1;
}

/**
 * build model matrix from position, rotation in radians, and scale (TRS order)
 * @param {Float32Array} out
 * @param {number[]} position - [x, y, z]
 * @param {number[]} rotation - [x, y, z]
 * @param {number[]} scale - [x, y, z]
 */
function mat4_from_euler_trs(out, position, rotation, scale) {
	const [px, py, pz] = position;
	const [rx, ry, rz] = rotation;
	const [sx, sy, sz] = scale;

	// rotation (ZYX euler order, column-major)
	const cx = Math.cos(rx), sinx = Math.sin(rx);
	const cy = Math.cos(ry), siny = Math.sin(ry);
	const cz = Math.cos(rz), sinz = Math.sin(rz);

	// column 0 (scaled by sx)
	out[0] = cy * cz * sx;
	out[1] = cy * sinz * sx;
	out[2] = -siny * sx;
	out[3] = 0;

	// column 1 (scaled by sy)
	out[4] = (sinx * siny * cz - cx * sinz) * sy;
	out[5] = (sinx * siny * sinz + cx * cz) * sy;
	out[6] = sinx * cy * sy;
	out[7] = 0;

	// column 2 (scaled by sz)
	out[8] = (cx * siny * cz + sinx * sinz) * sz;
	out[9] = (cx * siny * sinz - sinx * cz) * sz;
	out[10] = cx * cy * sz;
	out[11] = 0;

	// column 3 (translation)
	out[12] = px;
	out[13] = py;
	out[14] = pz;
	out[15] = 1;
}

/**
 * linear interpolate between two values
 * @param {number} a
 * @param {number} b
 * @param {number} t
 * @returns {number}
 */
function lerp(a, b, t) {
	return a + (b - a) * t;
}

/**
 * spherical linear interpolation for quaternions
 * @param {number[]} out - [x, y, z, w]
 * @param {number} ax
 * @param {number} ay
 * @param {number} az
 * @param {number} aw
 * @param {number} bx
 * @param {number} by
 * @param {number} bz
 * @param {number} bw
 * @param {number} t
 */
function quat_slerp(out, ax, ay, az, aw, bx, by, bz, bw, t) {
	let cosom = ax * bx + ay * by + az * bz + aw * bw;

	if (cosom < 0) {
		cosom = -cosom;
		bx = -bx; by = -by; bz = -bz; bw = -bw;
	}

	let scale0, scale1;
	if (1 - cosom > 0.000001) {
		const omega = Math.acos(cosom);
		const sinom = Math.sin(omega);
		scale0 = Math.sin((1 - t) * omega) / sinom;
		scale1 = Math.sin(t * omega) / sinom;
	} else {
		scale0 = 1 - t;
		scale1 = t;
	}

	out[0] = scale0 * ax + scale1 * bx;
	out[1] = scale0 * ay + scale1 * by;
	out[2] = scale0 * az + scale1 * bz;
	out[3] = scale0 * aw + scale1 * bw;
}

// binary search for largest index where timestamps[i] <= time
function find_keyframe(timestamps, time) {
	let lo = 0, hi = timestamps.length - 1;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (timestamps[mid] <= time)
			lo = mid;
		else
			hi = mid - 1;
	}
	return lo;
}

/**
 * multiply two quaternions: the result turns something by b, and then by a
 * @param {number[]} a
 * @param {number[]} b
 * @returns {number[]}
 */
function quat_multiply([ax, ay, az, aw], [bx, by, bz, bw]) {
	return [
		aw * bx + ax * bw + ay * bz - az * by,
		aw * by - ax * bz + ay * bw + az * bx,
		aw * bz + ax * by - ay * bx + az * bw,
		aw * bw - ax * bx - ay * by - az * bz
	];
}

/**
 * get where something is on a map from its placement data, for both doodads (MDDF) and buildings (MODF).
 * positions are measured from the north-western corner of the map, towards the east and south, with the height
 * in between. rotations are in degrees: first the third one around X, then the first one around -Z and
 * then the second one around Y. the bounds of tilted buildings in the files of the game only fit this order.
 * @param {number[]} position
 * @param {number[]} rotation
 * @param {number} scale - 1024 is the size of the model
 * @returns {{ translation: number[], rotation: number[], scale: number }}
 */
function get_placement(position, rotation, scale) {
	const turn = (degrees, axis) => {
		const half = degrees * DEG_TO_RAD / 2;
		return [0, 1, 2].map(i => i === axis ? Math.sin(half) : 0).concat(Math.cos(half));
	};

	const [x, y, z] = rotation;
	return {
		translation: [MAP_COORD_BASE - position[0], position[1], MAP_COORD_BASE - position[2]],
		rotation: quat_multiply(quat_multiply(turn(y + 90, 1), turn(-x, 2)), turn(z, 0)),
		scale: scale / 1024
	};
}

/**
 * compute model matrix from placement data, see get_placement().
 * @param {number[]} position
 * @param {number[]} rotation
 * @param {number} scale
 * @returns {Float32Array}
 */
function get_placement_matrix(position, rotation, scale) {
	const placement = get_placement(position, rotation, scale);
	const matrix = new Float32Array(16);
	mat4_from_quat_trs(matrix, placement.translation, placement.rotation, Array(3).fill(placement.scale));
	return matrix;
}

module.exports = {
	IDENTITY_MAT4,
	mat4_multiply,
	mat4_from_translation,
	mat4_from_quat,
	mat4_from_scale,
	mat4_copy,
	mat4_from_quat_trs,
	mat4_from_euler_trs,
	lerp,
	quat_slerp,
	quat_multiply,
	find_keyframe,
	get_placement,
	get_placement_matrix
};
