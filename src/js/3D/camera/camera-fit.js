/*!
	Part of wow.export (https://github.com/Kruithne/wow.export), License: MIT
	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */

// general model camera fit constants
const CAMERA_FIT_DISTANCE_MULTIPLIER = 2;
const CAMERA_FIT_CENTER_OFFSET_Y = -0.5;
const CAMERA_FIT_MAX_OFFSET_FACTOR = 0.2;

// where the camera is as seen from the model, at a diagonal angle and slightly above it
const CAMERA_FIT_DIRECTION = [Math.sin(Math.PI / 4), 0.3, Math.cos(Math.PI / 4)];

/**
 * Fit camera to bounding box using diagonal view approach
 * @param {{ min: number[], max: number[] }} bounding_box
 * @param {PerspectiveCamera} camera
 * @param {CameraControlsGL} controls
 */
function fit_camera_to_bounding_box(bounding_box, camera, controls) {
	if (!bounding_box)
		return;

	const min = bounding_box.min;
	const max = bounding_box.max;

	// calculate dimensions and max dimension
	const size_x = max[0] - min[0];
	const size_y = max[1] - min[1];
	const size_z = max[2] - min[2];
	const max_dimension = Math.max(size_x, size_y, size_z);

	// calculate center with offset, which is limited so that small models stay in view
	const offset = Math.max(CAMERA_FIT_CENTER_OFFSET_Y, -max_dimension * CAMERA_FIT_MAX_OFFSET_FACTOR);
	const center_x = (min[0] + max[0]) / 2;
	const center_y = (min[1] + max[1]) / 2 + offset;
	const center_z = (min[2] + max[2]) / 2;

	// calculate required distance based on camera FOV and object size
	const fov_radians = camera.fov * (Math.PI / 180);
	const distance = (max_dimension / 2) / Math.tan(fov_radians / 2) * CAMERA_FIT_DISTANCE_MULTIPLIER;

	// calculate camera position at diagonal angle with elevation
	const [offset_x, offset_y, offset_z] = CAMERA_FIT_DIRECTION.map(value => value * distance);

	// position camera
	camera.position[0] = center_x + offset_x;
	camera.position[1] = center_y + offset_y;
	camera.position[2] = center_z + offset_z;
	camera.lookAt(center_x, center_y, center_z);

	// update controls target
	if (controls) {
		controls.target[0] = center_x;
		controls.target[1] = center_y;
		controls.target[2] = center_z;

		controls.max_distance = distance * 3;
		controls.update();
	}
}

/**
 * Fit camera for character view - fixed position tuned for humanoid models
 * @param {PerspectiveCamera} camera
 * @param {CameraControlsGL|CharacterCameraControlsGL} controls
 * @param {boolean} orbit - target the character's vertical axis, so that orbiting keeps it centered
 */
function fit_camera_for_character(camera, controls, orbit) {
	camera.position[0] = 0;
	camera.position[1] = 1.609;
	camera.position[2] = 2.347;

	// both targets are on the same line of sight, so the view is identical
	const target_x = 0;
	const target_y = orbit ? 1.1396 : 1.247;
	const target_z = orbit ? 0 : 0.537;

	camera.lookAt(target_x, target_y, target_z);

	if (controls) {
		controls.target[0] = target_x;
		controls.target[1] = target_y;
		controls.target[2] = target_z;

		if (controls.update)
			controls.update();
	}
}

/**
 * Place the camera so that everything is just in view, from the same direction as
 * fit_camera_to_bounding_box(). Also adjusts what is too close or too far away to be drawn.
 * @param {Array<ArrayLike<number>>} positions - lists of coordinates
 * @param {PerspectiveCamera} camera
 * @param {number} [margin] - part of the view to leave empty on each side
 * @returns {boolean} whether there is anything to look at
 */
function fit_camera_to_positions(positions, camera, margin = 0.05) {
	const length = Math.hypot(...CAMERA_FIT_DIRECTION);
	const [fx, fy, fz] = CAMERA_FIT_DIRECTION.map(value => value / length);

	// the other axes of the view, which are right = up x forward, and up = forward x right
	const right_length = Math.hypot(fx, fz);
	const rx = fz / right_length, rz = -fx / right_length;
	const ux = fy * rz, uy = fz * rx - fx * rz, uz = -fy * rx;

	const slope_y = Math.tan(camera.fov * 0.5 * Math.PI / 180) * (1 - 2 * margin);
	const slope_x = slope_y * camera.aspect;

	// how far each side of the view has to be from the origin to have everything inside of it
	let left = -Infinity, right = -Infinity, bottom = -Infinity, top = -Infinity;
	let near = -Infinity, far = Infinity;

	for (const list of positions) {
		for (let i = 0; i < list.length; i += 3) {
			const x = list[i] * rx + list[i + 2] * rz;
			const y = list[i] * ux + list[i + 1] * uy + list[i + 2] * uz;
			const z = list[i] * fx + list[i + 1] * fy + list[i + 2] * fz;

			left = Math.max(left, z * slope_x - x);
			right = Math.max(right, z * slope_x + x);
			bottom = Math.max(bottom, z * slope_y - y);
			top = Math.max(top, z * slope_y + y);
			near = Math.max(near, z);
			far = Math.min(far, z);
		}
	}

	const distance = Math.max((left + right) / (2 * slope_x), (bottom + top) / (2 * slope_y));
	if (!Number.isFinite(distance) || !(distance > far))
		return false;

	const x = (right - left) / 2;
	const y = (top - bottom) / 2;
	const get_point = z => [x * rx + y * ux + z * fx, y * uy + z * fy, x * rz + y * uz + z * fz];

	camera.setPosition(...get_point(distance));
	camera.lookAt(...get_point(far));

	// effects can be closer or further away than the rest.
	camera.near = Math.max(distance - near, (distance - far) * 0.01) * 0.1;
	camera.far = (distance - far) * 10;
	camera.update_projection();
	return true;
}

module.exports = { fit_camera_to_bounding_box, fit_camera_for_character, fit_camera_to_positions };
