/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const path = require('path');

// Prototype: describes a model for scene_builder.py, which creates it in Blender. This takes the place of
// a glTF file, and is made from the same data. See README.md for what is missing.

const SOURCE = path.join(__dirname, '..', '..', 'src', 'js', '3D');
const BoneMapper = require(path.join(SOURCE, 'BoneMapper'));
const AnimMapper = require(path.join(SOURCE, 'AnimMapper'));
const EventMapper = require(path.join(SOURCE, 'EventMapper'));

const MAGIC = 'WOWSCENE';
const NO_GLOBAL_SEQUENCE = 0xFFFF;
const TRACKS = [['translation', 3], ['rotation', 4], ['scale', 3]];
const TYPES = new Map([[Float32Array, 'f4'], [Int32Array, 'i4'], [Uint32Array, 'u4'], [Uint8Array, 'u1']]);
const BILLBOARDS = [[0x8, 'spherical'], [0x10, 'x'], [0x20, 'y'], [0x40, 'z']];

const is_looping = track => track.globalSeq !== NO_GLOBAL_SEQUENCE && track.timestamps[0]?.length > 0;
const is_constant = values => values.every(value => value.every((v, i) => v === values[0][i]));

/** Arrays which grow, as the number of keyframes is not known at first. */
class KeyframePool {
	constructor(width) {
		this.width = width;
		this.count = 0;
		this.times = new Float32Array(1024);
		this.values = new Float32Array(1024 * width);
	}

	/** @returns {number} index of the first keyframe */
	add(timestamps, values) {
		const first = this.count;
		const count = first + timestamps.length;
		if (count > this.times.length) {
			const size = Math.max(count, this.times.length * 2);
			for (const [name, length] of [['times', size], ['values', size * this.width]]) {
				const larger = new Float32Array(length);
				larger.set(this[name]);
				this[name] = larger;
			}
		}

		for (let i = 0; i < timestamps.length; i++) {
			this.times[first + i] = timestamps[i] / 1000;
			for (let axis = 0; axis < this.width; axis++)
				this.values[(first + i) * this.width + axis] = values[i][axis];
		}

		this.count = count;
		return first;
	}
}

class SceneWriter {
	constructor() {
		this.blocks = {};
		this.chunks = [];
		this.offset = 0;
	}

	/**
	 * @param {string} name
	 * @param {TypedArray|Buffer} data
	 * @param {number} [width] - Values for each row, data is not an array without this
	 */
	add(name, data, width) {
		const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
		const padding = (4 - bytes.length % 4) % 4;
		this.blocks[name] = [this.offset, bytes.length, width === undefined ? undefined : TYPES.get(data.constructor), width];
		this.chunks.push(bytes, Buffer.alloc(padding));
		this.offset += bytes.length + padding;
	}

	/**
	 * @param {object} info
	 * @returns {Buffer}
	 */
	finish(info) {
		let json = Buffer.from(JSON.stringify({ ...info, blocks: this.blocks }), 'utf8');
		json = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, ' ')]);

		const header = Buffer.alloc(12, MAGIC, 'latin1');
		header.writeUInt32LE(json.length, 8);
		return Buffer.concat([header, json, ...this.chunks]);
	}
}

/**
 * Describe the skeleton and its animations.
 * @returns {{ bones: Array, loops: Array, animations: Array }}
 */
const add_skeleton = (writer, model) => {
	const { bones, animations } = model;
	const pools = TRACKS.map(([, width]) => new KeyframePool(width));

	// the animation, bone, track, first keyframe and number of keyframes, and whether these are steps.
	const channels = [];
	const loops = [];
	const animated = new Set();

	const has_loops = bones.some(bone => TRACKS.some(([name]) => is_looping(bone[name])));
	const is_moving = animations.map(({ flags }, i) =>
		(has_loops && (flags & 0x20) !== 0 && (flags & 0x40) === 0) ||
		bones.some(bone => TRACKS.some(([name]) => !is_looping(bone[name]) && bone[name].timestamps[i]?.length > 0)));

	for (const [bone_index, bone] of bones.entries()) {
		for (const [track_index, [name]] of TRACKS.entries()) {
			const track = bone[name];
			if (track.interpolation > 1)
				continue;

			const is_step = track.interpolation === 0 ? 1 : 0;
			if (is_looping(track)) {
				// only once, no matter how many animations there are.
				const count = is_constant(track.values[0]) ? 1 : track.timestamps[0].length;
				const timestamps = count === 1 ? [0] : track.timestamps[0];
				loops.push([bone_index, track_index, pools[track_index].add(timestamps, track.values[0].slice(0, count)), count, is_step]);
				continue;
			}

			for (let i = 0; i < animations.length; i++) {
				if (!is_moving[i])
					continue;

				const { timestamps, values } = model._get_keyframes(bone, name, i);
				if (timestamps.length > 0) {
					channels.push(i, bone_index, track_index, pools[track_index].add(timestamps, values), timestamps.length, is_step);
					animated.add(i);
				}
			}
		}
	}

	writer.add('channels', Int32Array.from(channels), 6);
	for (const [i, { times, values, count, width }] of pools.entries()) {
		writer.add('times' + i, times.subarray(0, count), 1);
		writer.add('values' + i, values.subarray(0, count * width), width);
	}

	writer.add('pivots', Float32Array.from(bones.flatMap(bone => Array.from(bone.pivot))), 3);
	return {
		loops,
		bones: bones.map((bone, i) => ({
			name: BoneMapper.get_bone_name(bone.boneID, i, bone.boneNameCRC),
			parent: bone.parentBone,
			billboard: BILLBOARDS.find(([flag]) => (bone.flags & flag) !== 0)?.[1]
		})),
		animations: animations.map((animation, i) => ({
			id: animation.id,
			variation: animation.variationIndex,
			name: AnimMapper.get_anim_name(animation.id),
			is_moving: animated.has(i) || (is_moving[i] && loops.length > 0),
			duration: animation.duration / 1000,
			moveSpeed: animation.movespeed,
			blendIn: animation.blendTimeIn / 1000,
			blendOut: animation.blendTimeOut / 1000,
			events: (model.animation_events[i] ?? []).map(({ id, data, bone, time }) => ({
				id, name: EventMapper.get_event_name(id), time: time / 1000, data, bone: bone < bones.length ? bone : undefined
			}))
		}))
	};
};

/**
 * @param {GLTFWriter} model - Which the exporter has filled
 * @returns {Buffer}
 */
const write_scene = (model) => {
	const writer = new SceneWriter();
	writer.add('positions', Float32Array.from(model.vertices), 3);
	writer.add('normals', Float32Array.from(model.normals), 3);
	for (const [i, uv] of model.uvs.entries())
		writer.add('uv' + i, Float32Array.from(uv), 2);

	if (model.bones.length > 0) {
		writer.add('joints', Uint8Array.from(model.boneIndices), 4);
		writer.add('weights', Uint8Array.from(model.boneWeights), 4);
	}

	const images = [];
	for (const [id, { matName }] of model.textures) {
		const file = model.texture_buffers.get(id);
		if (file)
			writer.add('image' + images.length, file.raw);

		images.push(path.basename(matName, path.extname(matName)));
	}

	const texture_names = [...model.textures.values()].map(({ matName }) => matName);

	// those which use a texture in another way than the first have a name of their own, like in glTF.
	const surfaces = images.map(() => []);
	const get_material_name = (image, { alphaMode = 'OPAQUE', alphaCutoff, doubleSided }) => {
		const key = [alphaMode, alphaCutoff, doubleSided].join();
		const known = surfaces[image];
		if (known?.includes(key) === false)
			known.push(key);

		return known?.indexOf(key) > 0 ? images[image] + '_' + alphaMode.toLowerCase() + (doubleSided ? '_twosided' : '') : images[image];
	};

	const meshes = model.meshes.map(({ name, triangles, matName, renderState, surface }, i) => {
		writer.add('triangles' + i, Uint32Array.from(triangles), 3);
		const image = Math.max(texture_names.indexOf(matName), 0);
		return { name, image, material: get_material_name(image, surface ?? {}), state: renderState };
	});

	return writer.finish({
		name: model.name,
		scale: model.scale,
		uvs: model.uvs.length,
		images,
		meshes,
		surfaces: model.surface_tracks,
		...(model.bones.length > 0 ? add_skeleton(writer, model) : undefined)
	});
};

module.exports = { MAGIC, write_scene };
