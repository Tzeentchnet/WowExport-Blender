/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

/**
 * Cameras and particle emitters of M2 models. These are only used for exports, so they are not
 * read together with the rest of the model.
 * See https://wowdev.wiki/M2#Cameras and https://wowdev.wiki/M2#Particle_emitters
 */
const { NO_GLOBAL_SEQUENCE } = require('./M2Generics');

// position of these arrays in the header
const HEADER_CAMERAS = 0x110;
const HEADER_PARTICLES = 0x128;

const CAMERA_SIZE = 116;
const PARTICLE_SIZE = 492;

const PARTICLE_FLAG_COMPRESSED_GRAVITY = 0x800000;
const PARTICLE_FLAG_MULTI_TEXTURE = 0x10000000;

const COMPRESSED_GRAVITY_SCALE = 0.04238648;
const FIXED_16 = 32767;

const CAMERA_NAMES = { 0: 'Portrait', 1: 'Character Info' };
const EMITTER_TYPES = { 1: 'Plane', 2: 'Sphere', 3: 'Spline', 4: 'Bone' };

// Cameras are for square portraits, except for the ones which fill the screen.
const PORTRAIT_ASPECT = 1;
const SCREEN_ASPECT = 16 / 9;

const read_float = data => data.readFloatLE();
const read_vec3 = data => Array.from(data.readFloatLE(3));

class ExtrasReader {
	/**
	 * @param {M2Loader} m2
	 * @param {Array} animations - Animations of the model or its own skeleton.
	 */
	constructor(m2, animations) {
		this.data = m2.data;
		this.ofs = m2.md21Ofs;
		this.animations = animations;
		this.stand = animations.findIndex(e => e.id === 0 && e.variationIndex === 0);
	}

	/**
	 * Read an M2Array.
	 * @param {number} position - Where it is, relative to the start of the model.
	 * @param {number} size - Size of an element.
	 * @param {function} read
	 * @returns {Array}
	 */
	array(position, size, read) {
		this.data.seek(this.ofs + position);
		const count = this.data.readUInt32LE();
		const array_ofs = this.data.readUInt32LE();

		return Array.from({ length: count }, (_, i) => {
			this.data.seek(this.ofs + array_ofs + i * size);
			return read(this.data, array_ofs + i * size);
		});
	}

	/**
	 * Read the values of a track during Stand, or the first animation which has any.
	 * @param {number} position
	 * @param {number} size
	 * @param {function} read
	 * @param {boolean} [only_stand]
	 * @returns {Array} empty if there are none.
	 */
	track(position, size, read, only_stand = false) {
		this.data.seek(this.ofs + position + 2);
		const is_loop = this.data.readUInt16LE() !== NO_GLOBAL_SEQUENCE;

		const entries = this.array(position + 12, 8, (data, entry_position) => ({ count: data.readUInt32LE(), entry_position }));
		const read_entry = index => this.array(entries[index].entry_position, size, read);

		// data of the other animations is in .anim files
		const has_values = index => entries[index]?.count > 0 && (is_loop || entries.length === 1 || (this.animations[index]?.flags & 0x20) !== 0);

		const first = is_loop || entries.length === 1 ? 0 : this.stand;
		if (has_values(first))
			return read_entry(first);

		const other = only_stand ? -1 : entries.findIndex((_, index) => has_values(index));
		return other === -1 ? [] : read_entry(other);
	}
}

/**
 * Get the cameras of a model. None of them move, even though the format allows it. The roll is
 * not included either, as next to no model has one.
 * @param {M2Loader} m2
 * @param {Array} animations
 * @returns {Array<{ type: number, name: string, position: number[], target: number[], near: number, far: number, fov: number, aspect: number }>}
 * Positions are in the coordinates of the game, the field of view is vertical and in radians.
 */
const read_cameras = (m2, animations) => {
	const reader = new ExtrasReader(m2, animations);

	return reader.array(HEADER_CAMERAS, CAMERA_SIZE, (data, start) => {
		const type = data.readInt32LE();
		const far = data.readFloatLE();
		const near = data.readFloatLE();

		data.move(20);
		const position = read_vec3(data);
		data.move(20);
		const target = read_vec3(data);

		// the field of view of the game is diagonal
		const aspect = type in CAMERA_NAMES ? PORTRAIT_ASPECT : SCREEN_ASPECT;
		const [diagonal] = reader.track(start + 96, 12, read_float);

		return { type, name: CAMERA_NAMES[type] ?? 'Camera', position, target, near, far, fov: (diagonal ?? 1) / Math.hypot(1, aspect), aspect };
	}).filter(({ position, target, near, far, fov }) =>
		far > near && near > 0 && fov > 0 && fov < Math.PI && position.some((v, i) => Math.abs(v - target[i]) > 1e-4));
};

const read_gravity = (data, flags) => {
	if ((flags & PARTICLE_FLAG_COMPRESSED_GRAVITY) === 0)
		return [0, 0, -data.readFloatLE()];

	const x = data.readInt8() / 128;
	const y = data.readInt8() / 128;
	const strength = data.readInt16LE() * COMPRESSED_GRAVITY_SCALE;
	const z = Math.sqrt(Math.max(1 - x * x - y * y, 0));

	return [x * Math.abs(strength), y * Math.abs(strength), z * strength];
};

/**
 * Get the particle emitters of a model.
 * @param {M2Loader} m2
 * @param {Array} animations
 * @returns {object[]} Values which change over time are as they are at the start of Stand.
 */
const read_particle_emitters = (m2, animations) => {
	const reader = new ExtrasReader(m2, animations);

	return reader.array(HEADER_PARTICLES, PARTICLE_SIZE, (data, start) => {
		data.move(4);
		const flags = data.readUInt32LE();
		const position = read_vec3(data);
		const bone = data.readUInt16LE();
		const texture = data.readUInt16LE();
		data.move(16);

		const blend = data.readUInt8();
		const type = data.readUInt8();
		data.move(6);
		const rows = data.readUInt16LE();
		const columns = data.readUInt16LE();

		const read_at = (position, read) => {
			data.seek(reader.ofs + start + position);
			return read(data);
		};

		const first = (position, size = 4, read = read_float) => reader.track(start + position, size, read)[0];

		// over the lifetime of a particle, which has times from 0 to 1
		const curve = (position, size, read) => {
			const times = reader.array(start + position, 2, data => data.readInt16LE() / FIXED_16);
			const values = reader.array(start + position + 8, size, read);
			return times.slice(0, values.length).map((time, i) => ({ time, value: values[i] }));
		};

		// without any keyframes, emitters are always enabled
		const is_enabled = reader.track(start + 456, 1, data => data.readUInt8(), true);
		const rate = reader.track(start + 176, 4, read_float, true);

		return {
			bone,
			position,
			textures: (flags & PARTICLE_FLAG_MULTI_TEXTURE) !== 0 ? [texture & 0x1F, (texture >> 5) & 0x1F, (texture >> 10) & 0x1F] : [texture],
			info: {
				type: EMITTER_TYPES[type] ?? 'Unknown',
				flags,
				blend,
				rows,
				columns,
				activeInStand: rate.some(e => e > 0) && (is_enabled.length === 0 || is_enabled.some(e => e > 0)),
				rate: first(176),
				rateVariation: read_at(196, read_float),
				speed: first(52),
				speedVariation: first(72),
				lifespan: first(152),
				lifespanVariation: read_at(172, read_float),
				verticalRange: first(92),
				horizontalRange: first(112),
				areaLength: first(200),
				areaWidth: first(220),
				gravity: first(132, 4, data => read_gravity(data, flags)),
				drag: read_at(372, read_float),
				colors: curve(260, 12, data => read_vec3(data).map(v => v / 255)),
				opacity: curve(276, 2, data => data.readInt16LE() / FIXED_16),
				sizes: curve(292, 8, data => Array.from(data.readFloatLE(2)))
			}
		};
	});
};

module.exports = { read_cameras, read_particle_emitters };
