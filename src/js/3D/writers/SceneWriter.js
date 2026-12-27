/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const core = require('../../core');
const generics = require('../../generics');
const log = require('../../log');
const ExportHelper = require('../../casc/export-helper');
const BufferWrapper = require('../../buffer');
const BoneMapper = require('../BoneMapper');
const AttachmentMapper = require('../AttachmentMapper');
const AnimMapper = require('../AnimMapper');
const { ModelWriter, MAX_INTERPOLATION, is_looping, get_loop_keyframes, get_billboard, look_at } = require('./ModelWriter');

// How the tracks of a bone are written, along with how many numbers their values have.
const TRACKS = [['translation', 3], ['rotation', 4], ['scale', 3]];

// Names which NumPy has for the types of arrays, see scene.py of the Blender extension.
const TYPES = new Map([[Float32Array, '<f4'], [Int32Array, '<i4'], [Uint8Array, '|u1']]);

const INITIAL_KEYFRAMES = 1024;

/**
 * Keyframes of all bones and animations for a kind of track. This grows as needed, since it is not
 * known how many there are until all of them have been added.
 */
class KeyframeList {
	/**
	 * @param {number} width - Numbers for each value.
	 */
	constructor(width) {
		this.width = width;
		this.count = 0;
		this._times = new Float32Array(INITIAL_KEYFRAMES);
		this._values = new Float32Array(INITIAL_KEYFRAMES * width);
	}

	get times() {
		return this._times.subarray(0, this.count);
	}

	get values() {
		return this._values.subarray(0, this.count * this.width);
	}

	/**
	 * @param {number[]} timestamps - In milliseconds.
	 * @param {Array<number[]>} values
	 * @returns {number} Index of the first of these keyframes.
	 */
	add(timestamps, values) {
		const first = this.count;
		this.count += timestamps.length;
		if (this.count > this._times.length)
			this._grow(Math.max(this.count, this._times.length * 2));

		// a few tracks do not have their keyframes in order.
		const is_sorted = timestamps.every((time, i) => i === 0 || time >= timestamps[i - 1]);
		const order = is_sorted ? null : [...timestamps.keys()].sort((a, b) => timestamps[a] - timestamps[b]);

		for (let i = 0; i < timestamps.length; i++) {
			const index = order ? order[i] : i;
			this._times[first + i] = timestamps[index] / 1000;
			for (let axis = 0; axis < this.width; axis++)
				this._values[(first + i) * this.width + axis] = values[index][axis];
		}

		return first;
	}

	/**
	 * @private
	 * @param {number} size
	 */
	_grow(size) {
		const times = new Float32Array(size);
		const values = new Float32Array(size * this.width);
		times.set(this._times);
		values.set(this._values);
		this._times = times;
		this._values = values;
	}
}

/**
 * Describes a model for the Blender extension, which creates it from this. It is only for .blend exports,
 * where nothing but the extension that comes with the application ever reads it. So unlike with glTF, it
 * can change at any time, has a place for everything, and does not have to repeat what loops on its own.
 *
 * It starts with the length of its JSON, where { array: [offset, bytes, type, width] } stands for one of the
 * arrays after it.
 */
class SceneWriter extends ModelWriter {
	/**
	 * Construct a new SceneWriter instance.
	 * @param {string} out
	 * @param {string} name
	 */
	constructor(out, name) {
		super(out, name);
		this._chunks = [];
		this._size = 0;
	}

	/**
	 * @param {boolean} [overwrite=true]
	 */
	async write(overwrite = true) {
		const file = ExportHelper.replaceExtension(this.out, '.scene');
		if (!overwrite && await generics.fileExists(file))
			return;

		const { materials, indices } = this._get_materials();
		const model = {
			units: this.space.units,
			front: this.space.front,
			scale: this.scale,
			skins: this.skins,
			tracks: this.surface_tracks,
			materials: materials.map(({ name, texture }) => ({ name, image: texture })),
			// the first materials are those of the textures.
			images: [...this.textures.keys()].map((id, i) => ({ name: materials[i].name, data: this._add_array(this.texture_buffers.get(id).raw) })),
			...this._describe_meshes(indices),
			...(this.bones.length > 0 ? this._describe_skeleton() : undefined),
			cameras: this.cameras.map(({ name, position, target, near, far, fov }) => ({
				name: this.name + '_' + name,
				position,
				rotation: look_at(position, target),
				near,
				far,
				fov
			}))
		};

		let json = Buffer.from(JSON.stringify(model), 'utf8');
		json = Buffer.concat([json, Buffer.alloc(get_padding(json.length), ' ')]);

		const header = Buffer.alloc(4);
		header.writeUInt32LE(json.length);
		await new BufferWrapper(Buffer.concat([header, json, ...this._chunks])).writeToFile(file);
	}

	/**
	 * @private
	 * @param {Map<object, number>} materials - Index of the material of each mesh.
	 * @returns {{ vertices: object[], meshes: object[] }}
	 */
	_describe_meshes(materials) {
		const has_bones = this.bones.length > 0;
		const vertices = [];
		const meshes = [];

		const add = (prefix, source, uvs, attachment) => {
			const is_skinned = has_bones && source.boneIndices?.length > 0;
			vertices.push({
				positions: this._add_floats(source.vertices, 3),
				normals: this._add_floats(source.normals, 3),
				uvs: uvs.map(uv => this._add_floats(uv, 2)),
				joints: is_skinned ? this._add_array(Uint8Array.from(source.boneIndices), 4) : undefined,
				weights: is_skinned ? this._add_array(Uint8Array.from(source.boneWeights), 4) : undefined,
				...(is_skinned ? undefined : attachment)
			});

			for (const mesh of source.meshes) {
				meshes.push({
					name: prefix + '_' + mesh.name,
					vertices: vertices.length - 1,
					triangles: this._add_array(Int32Array.from(mesh.triangles), 3),
					material: materials.get(mesh),
					state: mesh.renderState,
					skins: mesh.skinImages
				});
			}
		};

		add(this.name, this, this.uvs);
		for (const equip of this.equipment_models) {
			const attachment = this.bones[equip.attachment?.bone] ? { bone: equip.attachment.bone, position: equip.attachment.position } : undefined;
			add(equip.name, equip, [equip.uv, equip.uv2].filter(uv => uv?.length > 0), attachment);
		}

		return { vertices, meshes };
	}

	/**
	 * @private
	 * @returns {object}
	 */
	_describe_skeleton() {
		const has_animations = core.config.modelsExportAnimations;
		const posed_bones = has_animations ? new Set() : this._get_posed_bones();
		const has_bone = ({ bone }) => this.bones[bone] !== undefined;

		return {
			bones: this.bones.map((bone, i) => ({
				name: BoneMapper.get_bone_name(bone.boneID, i, bone.boneNameCRC),
				parent: bone.parentBone,
				pivot: Array.from(bone.pivot),
				billboard: get_billboard(bone.flags, this.space),
				pose: posed_bones.has(i) ? this._get_pose(bone) : undefined
			})),
			attachments: this.attachments.filter(has_bone).map(({ id, bone, position }) => ({
				name: AttachmentMapper.get_attachment_name(id),
				bone,
				position,
				info: id
			})),
			emitters: this.emitters.map((emitter, i) => ({ name: 'Particles_' + i, ...emitter })).filter(has_bone),
			...(has_animations ? this._describe_animations() : undefined)
		};
	}

	/**
	 * @private
	 * @returns {{ animations: object[], channels: object, loops: Array<number[]>, keyframes: Array<{ times: object, values: object }> }}
	 */
	_describe_animations() {
		const keyframes = TRACKS.map(([, width]) => new KeyframeList(width));
		const is_moving = this._get_moving_animations();

		// the animation, bone, kind of track, first keyframe, number of keyframes and whether these are steps.
		const channels = [];

		// the same without the animation, for tracks which loop no matter which one is playing.
		const loops = [];

		// animations with any channels.
		const animated = new Set();

		const add_keyframes = (track, { timestamps, values }, is_step) => [track, keyframes[track].add(timestamps, values), timestamps.length, is_step];

		for (const [bone_index, bone] of this.bones.entries()) {
			for (const [track_index, [name]] of TRACKS.entries()) {
				const track = bone[name];
				if (track.interpolation > MAX_INTERPOLATION) {
					log.write('Bone %d has unsupported interpolation type for %s, skipping.', bone_index, name);
					continue;
				}

				const is_step = track.interpolation === 0 ? 1 : 0;
				if (is_looping(track)) {
					loops.push([bone_index, ...add_keyframes(track_index, get_loop_keyframes(track), is_step)]);
					continue;
				}

				for (let i = 0; i < this.animations.length; i++) {
					const found = is_moving[i] ? this._get_keyframes(bone, name, i) : null;
					if (found?.timestamps.length > 0) {
						channels.push(i, bone_index, ...add_keyframes(track_index, found, is_step));
						animated.add(i);
					}
				}
			}
		}

		return {
			animations: this.animations.map(({ id, variationIndex, export_name }, i) => ({
				id,
				variation: variationIndex,
				name: export_name ?? AnimMapper.get_anim_name(id),
				is_renamed: export_name !== undefined,
				moves_bones: is_moving[i] && (animated.has(i) || loops.length > 0),
				info: this._get_animation_info(i)
			})),
			channels: this._add_array(Int32Array.from(channels), 6),
			loops,
			keyframes: keyframes.map(({ times, values, width }) => ({ times: this._add_array(times, 1), values: this._add_array(values, width) }))
		};
	}

	/**
	 * @private
	 * @param {Iterable<number>} values
	 * @param {number} width - Numbers in each row.
	 * @returns {object} What stands for it in the JSON.
	 */
	_add_floats(values, width) {
		return this._add_array(Float32Array.from(values), width);
	}

	/**
	 * @private
	 * @param {Float32Array|Int32Array|Uint8Array} array
	 * @param {number} [width] - Numbers in each row. Images are not made of rows.
	 * @returns {object} What stands for it in the JSON.
	 */
	_add_array(array, width) {
		const bytes = Buffer.from(array.buffer, array.byteOffset, array.byteLength);
		const padding = get_padding(bytes.length);
		const offset = this._size;

		this._chunks.push(bytes, Buffer.alloc(padding));
		this._size += bytes.length + padding;
		return { array: [offset, bytes.length, TYPES.get(array.constructor), width] };
	}
}

// arrays are read without copying them, which needs them to start at a multiple of the size of their numbers.
const get_padding = length => (4 - length % 4) % 4;

module.exports = SceneWriter;
