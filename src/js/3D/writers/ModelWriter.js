/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>, Marlamin <marlamin@marlamin.com>
	License: MIT

	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */
const path = require('path');
const core = require('../../core');
const BonePose = require('../BonePose');
const EventMapper = require('../EventMapper');
const MeshCounter = require('../MeshCounter');
const { ExportSpace } = require('../ExportSpace');
const { NO_GLOBAL_SEQUENCE } = require('../loaders/M2Generics');

const TRACKS = ['translation', 'rotation', 'scale'];

// Tracks of bones above linear interpolation are not supported.
const MAX_INTERPOLATION = 1;

// Flags of bones which face the camera, either completely or by only turning around one of their axes.
const BONE_BILLBOARDS = [[0x8, 'spherical'], [0x10, 'x'], [0x20, 'y'], [0x40, 'z']];

// Settings of particle emitters which are measured in yards.
const EMITTER_LENGTHS = ['speed', 'areaLength', 'areaWidth', 'gravity'];

/**
 * Get how a bone faces the camera.
 * @param {number} flags
 * @param {ExportSpace} space
 * @returns {string|undefined} "spherical" or the axis it turns around, undefined for most bones.
 */
const get_billboard = (flags, space) => {
	const axis = BONE_BILLBOARDS.find(([flag]) => (flags & flag) !== 0)?.[1];
	return space.turn === 0 ? axis : { x: 'y', y: 'x' }[axis] ?? axis;
};

/**
 * Check if a track loops on its own, no matter which animation is playing.
 * @param {object} track
 * @returns {boolean}
 */
function is_looping(track) {
	return track.globalSeq !== NO_GLOBAL_SEQUENCE && track.timestamps[0]?.length > 0;
}

/**
 * Get the keyframes of a looping track. Many of them never change, these only need the first.
 * @param {object} track
 * @returns {{ timestamps: number[], values: Array<number[]> }}
 */
function get_loop_keyframes(track) {
	const timestamps = track.timestamps[0];
	const values = track.values[0];
	if (values.every(value => is_equal(value, values[0])))
		return { timestamps: [0], values: [values[0]] };

	return { timestamps, values };
}

/**
 * @param {number[]} a
 * @param {number[]} b
 * @returns {boolean}
 */
function is_equal(a, b) {
	return a.every((v, i) => v === b[i]);
}

/**
 * Interpolate between two values, vectors with four components are rotations.
 * @param {number[]} a
 * @param {number[]} b
 * @param {number} t
 * @returns {number[]}
 */
function interpolate(a, b, t) {
	const is_rotation = a.length === 4;
	const sign = is_rotation && a.reduce((sum, v, i) => sum + v * b[i], 0) < 0 ? -1 : 1;
	const result = Array.from(a, (v, i) => v * (1 - t) + b[i] * sign * t);
	if (!is_rotation)
		return result;

	const length = Math.hypot(...result) || 1;
	return result.map(v => v / length);
}

/**
 * Get the rotation of a camera, which in glTF looks along -Z with +Y as up.
 * @param {number[]} position
 * @param {number[]} target
 * @returns {number[]}
 */
function look_at(position, target) {
	const x = target[0] - position[0];
	const y = target[1] - position[1];
	const z = target[2] - position[2];

	// turn around the vertical axis, and then up or down
	const yaw = Math.atan2(-x, -z) / 2;
	const pitch = Math.atan2(y, Math.hypot(x, z)) / 2;

	return [
		Math.cos(yaw) * Math.sin(pitch),
		Math.sin(yaw) * Math.cos(pitch),
		-Math.sin(yaw) * Math.sin(pitch),
		Math.cos(yaw) * Math.cos(pitch)
	];
}

/**
 * Repeat the keyframes of a looping track for as long as an animation takes.
 * @param {object} track
 * @param {number} loop - Duration of the loop, in milliseconds.
 * @param {number} duration - Duration of the animation, in milliseconds.
 * @returns {{ timestamps: number[], values: Array<number[]> }}
 */
function repeat_loop(track, loop, duration) {
	const { timestamps: loop_timestamps, values: loop_values } = get_loop_keyframes(track);
	if (loop_timestamps.length === 1 || !(loop > 0) || !(duration > 0))
		return { timestamps: [0], values: [loop_values[0]] };

	const timestamps = [];
	const values = [];
	for (let start = 0; start < duration; start += loop) {
		for (let i = 0; i < loop_timestamps.length; i++) {
			const time = start + loop_timestamps[i];
			const last = timestamps.length - 1;

			if (time > duration) {
				if (i > 0 && track.interpolation > 0 && timestamps[last] < duration) {
					timestamps.push(duration);
					values.push(interpolate(values[last], loop_values[i], (duration - timestamps[last]) / (time - timestamps[last])));
				}

				return { timestamps, values };
			}

			if (last >= 0 && time <= timestamps[last]) {
				if (is_equal(loop_values[i], values[last]))
					continue;

				// The loop does not end how it starts. Keyframes can not be at the same time.
				timestamps[last] = Math.max(time - 1, ((timestamps[last - 1] ?? 0) + time) / 2);
			}

			timestamps.push(time);
			values.push(loop_values[i]);
		}
	}

	return { timestamps, values };
}

/**
 * What exporters know about a model with a skeleton, for the writers of files which can have one.
 *
 * It is given to this as the game has it, in yards and facing +X. Everything is converted to the units and
 * front of the file as it is added, so the rest of the writers does not have to know about them.
 */
class ModelWriter {
	/**
	 * Construct a new ModelWriter instance, use one of the classes based on it instead.
	 * @param {string} out
	 * @param {string} name
	 */
	constructor(out, name) {
		this.out = out;
		this.name = name;
		this.space = ExportSpace.from_settings();

		this.vertices = [];
		this.normals = [];
		this.uvs = [];
		this.boneWeights = [];
		this.boneIndices = [];
		this.bones = [];
		this.animations = [];
		this.animation_events = [];
		this.glow_strength = null;
		this.baked_light = null;
		this.layer_weights = null;
		this.global_loops = [];

		this.textures = new Map();
		this.texture_buffers = new Map();
		this.meshes = [];

		// equipment models to append
		this.equipment_models = [];

		this.attachments = [];
		this.emitters = [];
		this.cameras = [];

		this.skins = null;
		this.scale = 1;
		this.surface_tracks = [];
	}

	/**
	 * Set the size of the whole model.
	 * @param {number} scale
	 */
	setScale(scale) {
		this.scale = scale;
	}

	/**
	 * Set the tracks which the render state of meshes refers to, see SurfaceTracks.
	 * @param {object[]} tracks
	 */
	setSurfaceTracks(tracks) {
		this.surface_tracks = tracks;
	}

	/**
	 * Set the skins which can be chosen between, see the skinImages of meshes. This is only for the
	 * Blender extension, other software would show the geosets of all skins at once.
	 * @param {string[]} names
	 * @param {number} selected
	 */
	setSkins(names, selected) {
		this.skins = { skins: names, selected };
	}

	/**
	 * Set the texture map used for this writer.
	 * @param {Map} textures
	 */
	setTextureMap(textures) {
		this.textures = textures;
	}

	/**
	 * Set the texture buffers for embedding in GLB.
	 * @param {Map} texture_buffers
	 */
	setTextureBuffers(texture_buffers) {
		this.texture_buffers = texture_buffers;
	}

	/**
	 * Set the bones array for this writer.
	 * @param {Array} bones - Without a default_value of their scale, this is the first of the first animation.
	 */
	setBonesArray(bones) {
		const { space } = this;
		const convert = (track, convert_value) => ({ ...track, values: track.values.map(values => values.map(convert_value)) });

		this.bones = space.is_default ? bones : bones.map(bone => ({
			...bone,
			pivot: space.position(bone.pivot),
			translation: convert(bone.translation, value => space.position(value)),
			rotation: convert(bone.rotation, value => space.rotation(value)),
			scale: { ...convert(bone.scale, value => space.axis_scale(value)), default_value: bone.scale.default_value && space.axis_scale(bone.scale.default_value) }
		}));
	}

	/**
	 * Set the vertices array for this writer.
	 * @param {Array} vertices 
	 */
	setVerticesArray(vertices) {
		this.vertices = this.space.positions(vertices);
	}

	/**
	 * Set the normals array for this writer.
	 * @param {Array} normals 
	 */
	setNormalArray(normals) {
		this.normals = this.space.normals(normals);
	}

	/**
	 * Add a UV array for this writer.
	 * @param {Array} uvs
	 */
	addUVArray(uvs) {
		this.uvs.push(uvs);
	}

	/**
	 * Set the bone weights array for this writer.
	 * @param {Array} boneWeights 
	 */
	setBoneWeightArray(boneWeights) {
		this.boneWeights = boneWeights;
	}

	/**
	 * Set the bone indicies array for this writer.
	 * @param {Array} boneIndices
	 */
	setBoneIndexArray(boneIndices) {
		this.boneIndices = boneIndices;
	}

	/**
	 * Set the animations array for this writer.
	 * @param {Array} animations - Those with an export_name are called this instead of their own name.
	 */
	setAnimations(animations) {
		const { space } = this;
		this.animations = space.is_default ? animations : animations.map(animation => ({ ...animation, movespeed: space.length(animation.movespeed) }));
	}

	/**
	 * Set how long the loops of tracks which are not part of an animation take.
	 * @param {number[]} loops - Durations in milliseconds.
	 */
	setGlobalLoops(loops) {
		this.global_loops = loops;
	}

	/**
	 * Set what happens during each of the animations, such as footsteps.
	 * @param {Array<Array<{ id: string, data: number, bone: number, time: number }>>} events - Time is in milliseconds.
	 */
	setAnimationEvents(events) {
		this.animation_events = events;
	}

	/**
	 * Set the attachment points for this writer, which are exported as nodes without a mesh.
	 * @param {Array} attachments - Array of {id, bone, position}, in the space of the model.
	 */
	setAttachments(attachments) {
		const { space } = this;
		this.attachments = space.is_default ? attachments : attachments.map(attachment => ({ ...attachment, position: space.position(attachment.position) }));
	}

	/**
	 * Set the particle emitters, which are exported as nodes with their settings. These refer to the axes
	 * of the game, so if the model is turned, the nodes are as well.
	 * @param {Array<{ bone: number, position: number[], info: object }>} emitters - In the space of the model.
	 */
	setParticleEmitters(emitters) {
		const { space } = this;
		this.emitters = space.is_default ? emitters : emitters.map(({ bone, position, info }) => ({
			bone,
			position: space.position(position),
			rotation: space.get_game_axes(),
			info: {
				...info,
				...Object.fromEntries(EMITTER_LENGTHS.map(key => [key, space.length(info[key])])),
				sizes: info.sizes.map(({ time, value }) => ({ time, value: space.length(value) }))
			}
		}));
	}

	/**
	 * Set the cameras for this writer.
	 * @param {Array<{ type: number, name: string, position: number[], target: number[], near: number, far: number, fov: number, aspect: number }>} cameras
	 */
	setCameras(cameras) {
		const { space } = this;
		this.cameras = space.is_default ? cameras : cameras.map(camera => ({
			...camera,
			position: space.position(camera.position),
			target: space.position(camera.target),
			near: space.length(camera.near),
			far: space.length(camera.far)
		}));
	}

	/**
	 * Get the keyframes of a bone during an animation. Animations which do not scale the bone
	 * themselves use its scale from the first animation, which is what sizes attached equipment
	 * correctly.
	 * @param {object} bone
	 * @param {string} name - Name of the track.
	 * @param {number} animation_index
	 * @returns {{ timestamps: number[], values: Array<number[]> }}
	 */
	_get_keyframes(bone, name, animation_index) {
		const track = bone[name];
		if (is_looping(track))
			return repeat_loop(track, this.global_loops[track.globalSeq], this.animations[animation_index]?.duration);

		const timestamps = track.timestamps[animation_index];
		if (timestamps?.length > 0)
			return { timestamps, values: track.values[animation_index] };

		const fallback = name === 'scale' ? track.default_value ?? track.values[0]?.[0] : undefined;
		if (fallback === undefined || fallback.every(v => v === 1))
			return { timestamps: [], values: [] };

		return { timestamps: [0], values: [fallback] };
	}

	/**
	 * Get the bones to pose when there are no animations. Points such as the hands are not at
	 * their position until bones are animated, which are otherwise also what gives equipment its
	 * size. Bones which affect the model itself are not included, so it remains in its rest pose.
	 * @returns {Set<number>}
	 */
	_get_posed_bones() {
		const deforming = new Set();
		for (const { boneIndices, boneWeights } of [this, ...this.equipment_models]) {
			for (let i = 0; i < (boneWeights?.length ?? 0); i++) {
				if (boneWeights[i] === 0)
					continue;

				let index = boneIndices[i];
				while (this.bones[index] && !deforming.has(index)) {
					deforming.add(index);
					index = this.bones[index].parentBone;
				}
			}
		}

		const posed = new Set();
		for (const attachment of [...this.attachments, ...this.equipment_models.map(e => e.attachment)]) {
			let index = attachment?.bone ?? -1;
			while (this.bones[index] && !deforming.has(index)) {
				posed.add(index);
				index = this.bones[index].parentBone;
			}
		}

		return posed;
	}

	/**
	 * Get the pose of a bone at the start of Stand, relative to its rest pose.
	 * @param {object} bone
	 * @returns {{ translation: number[]|undefined, rotation: number[]|undefined, scale: number[]|undefined }}
	 */
	_get_pose(bone) {
		const index = Math.max(this.animations.findIndex(e => e.id === 0 && e.variationIndex === 0), 0);
		const [translation, rotation, scale] = TRACKS.map(track => this._get_keyframes(bone, track, index).values[0]);
		const length = rotation && Math.hypot(...rotation);
		return { translation, rotation: rotation && Array.from(rotation, v => v / length), scale: scale && Array.from(scale) };
	}

	/**
	 * Get the vertices of the model or something that it wears, in the pose that it has at first.
	 * @private
	 * @param {ModelWriter|object} source
	 * @param {BonePose} pose
	 * @returns {ArrayLike<number>}
	 */
	_get_posed_vertices({ vertices, boneIndices, boneWeights, attachment }, pose) {
		const is_skinned = this.bones.length > 0 && boneIndices?.length > 0;
		if (!is_skinned && this.bones[attachment?.bone] === undefined)
			return vertices;

		const result = new Float32Array(vertices.length);
		for (let vertex = 0; vertex * 3 < vertices.length; vertex++) {
			const position = Array.from({ length: 3 }, (_, axis) => vertices[vertex * 3 + axis]);
			if (!is_skinned) {
				result.set(pose.get_position(attachment.bone, position.map((value, axis) => value + attachment.position[axis])), vertex * 3);
				continue;
			}

			const sum = [0, 0, 0];
			let total = 0;
			for (let i = vertex * 4; i < vertex * 4 + 4; i++) {
				const weight = boneWeights[i];
				if (weight === 0 || this.bones[boneIndices[i]] === undefined)
					continue;

				total += weight;
				for (const [axis, value] of pose.get_position(boneIndices[i], position).entries())
					sum[axis] += value * weight;
			}

			result.set(total === 0 ? position : sum.map(value => value / total), vertex * 3);
		}

		return result;
	}

	/**
	 * Count the triangles, and how much space they take in the pose that the model has at first. This is the start
	 * of Stand if there are animations, as it is in Blender.
	 * @returns {{ triangles: number, bounds: object|undefined }}
	 */
	_count_triangles() {
		const posed_bones = core.config.modelsExportAnimations ? undefined : this._get_posed_bones();
		const pose = new BonePose(this.bones, (bone, i) => posed_bones === undefined || posed_bones.has(i) ? this._get_pose(bone) : {});

		const counter = new MeshCounter();
		for (const source of [this, ...this.equipment_models]) {
			const vertices = this._get_posed_vertices(source, pose);
			for (const { triangles } of source.meshes)
				counter.add(vertices, triangles);
		}

		return { triangles: counter.triangles, bounds: counter.get_bounds(this.scale) };
	}

	/**
	 * Check which animations move any bones. Those without any keyframes (such as aliases) do not.
	 * Tracks which loop on their own are part of all others, including those where nothing else moves.
	 * @returns {boolean[]}
	 */
	_get_moving_animations() {
		const has_loops = this.bones.some(bone => TRACKS.some(track => is_looping(bone[track])));
		return this.animations.map(({ flags }, i) =>
			(has_loops && (flags & 0x20) !== 0 && (flags & 0x40) === 0) ||
			this.bones.some(bone => TRACKS.some(track => !is_looping(bone[track]) && bone[track].timestamps[i]?.length > 0))
		);
	}

	/**
	 * Get the animations which change nothing, neither bones nor surfaces.
	 * @returns {number[]} their indices
	 */
	get_empty_animations() {
		const is_moving = this._get_moving_animations();

		// simple materials do not change.
		const tracks = core.config.exportSimpleMaterials ? [] : this.surface_tracks;
		return [...this.animations.keys()].filter(i => !is_moving[i] && !tracks.some(track => track.animations?.[i]));
	}

	/**
	 * Get what is known about an animation, apart from its keyframes. Times are in seconds.
	 * @param {number} index
	 * @returns {object}
	 */
	_get_animation_info(index) {
		const animation = this.animations[index];
		return {
			duration: animation.duration / 1000,
			moveSpeed: animation.movespeed,
			blendIn: animation.blendTimeIn / 1000,
			blendOut: animation.blendTimeOut / 1000,
			events: this.animation_events[index]?.map(({ id, data, bone, time }) => ({
				id,
				name: EventMapper.get_event_name(id),
				time: time / 1000,
				data,
				bone: bone < this.bones.length ? bone : undefined
			}))
		};
	}

	/**
	 * Get the materials of all meshes. The first are those of the textures, in the same order. Meshes
	 * can use a texture in different ways, each of which needs a material of its own.
	 * @returns {{ materials: Array<{ name: string, texture: number, surface: object|undefined }>, indices: Map<object, number> }}
	 * indices has the material of each mesh, which is the first if it has no texture.
	 */
	_get_materials() {
		const names = [...this.textures.values()].map(({ matName }) => matName);
		const by_name = new Map(names.map((name, i) => [name, i]));
		const materials = names.map((name, texture) => ({ name: path.basename(name, path.extname(name)), texture, surface: undefined }));

		const known = new Map();
		const indices = new Map();
		for (const mesh of [...this.meshes, ...this.equipment_models.flatMap(equip => equip.meshes)]) {
			const texture = by_name.get(mesh.matName);
			if (texture === undefined) {
				indices.set(mesh, 0);
				continue;
			}

			const surface = mesh.surface ?? {};
			const key = texture + JSON.stringify(surface);
			if (!known.has(key)) {
				if (materials[texture].surface === undefined) {
					materials[texture].surface = surface;
					known.set(key, texture);
				} else {
					const suffix = (surface.alphaMode ?? 'OPAQUE').toLowerCase() + (surface.doubleSided ? '_twosided' : '');
					known.set(key, materials.length);
					materials.push({ name: materials[texture].name + '_' + suffix, texture, surface });
				}
			}

			indices.set(mesh, known.get(key));
		}

		return { materials, indices };
	}

	/**
	 * Add a mesh to this writer.
	 * @param {string} name
	 * @param {Array} triangles
	 * @param {string} matName
	 * @param {object} [renderState] Game render state, written as glTF extras.
	 * @param {object} [surface] Transparency and sidedness, see get_surface().
	 * @param {Array<number[]|null>} [skinImages] Images used by each skin, null for skins without this mesh.
	 * @param {object} [wmoState] Render state for the shaders of WMOs, which are not those of other models.
	 */
	addMesh(name, triangles, matName, renderState, surface, skinImages, wmoState) {
		this.meshes.push({ name, triangles, matName, renderState, surface, skinImages, wmoState });
	}

	/**
	 * Set how bright the glows of a WMO are at each vertex, written as application-specific attribute.
	 * @param {number[]} values - From 0 to 1.
	 */
	setGlowStrength(values) {
		this.glow_strength = values;
	}

	/**
	 * Set the light which is baked into a WMO, written as application-specific attribute.
	 * @param {Float32Array} values - RGB for each vertex, where 1 is a texture at its own brightness.
	 */
	setBakedLight(values) {
		this.baked_light = values;
	}

	/**
	 * Set how much there is of each layer on surfaces of a WMO which have several, written as application-specific attribute.
	 * @param {Float32Array} values - Those of the first three layers for each vertex and how dark it is, from 0 to 1.
	 */
	setLayerWeights(values) {
		this.layer_weights = values;
	}

	/**
	 * Add an equipment model to be exported alongside the main model.
	 * Equipment shares the main model's skeleton via bone index remapping.
	 * @param {object} equip - Equipment data
	 * @param {string} equip.name - Equipment name for mesh naming
	 * @param {Float32Array} equip.vertices - Vertex positions
	 * @param {Float32Array} equip.normals - Vertex normals
	 * @param {Float32Array} equip.uv - UV coordinates
	 * @param {Float32Array} equip.uv2 - Secondary UV coordinates (optional)
	 * @param {Uint8Array} equip.boneIndices - Bone indices (remapped to char skeleton)
	 * @param {Uint8Array} equip.boneWeights - Bone weights
	 * @param {Array} equip.meshes - Array of {name, triangles, matName, renderState, surface}
	 * @param {object} [equip.attachment] - Bone index and position of the attachment point (non-skinned equipment)
	 */
	addEquipmentModel(equip) {
		const { space } = this;
		const { vertices, normals, attachment } = equip;
		this.equipment_models.push(space.is_default ? equip : {
			...equip,
			vertices: space.positions(vertices),
			normals: space.normals(normals),
			attachment: attachment && { ...attachment, position: space.position(attachment.position) }
		});
	}
}

module.exports = { ModelWriter, MAX_INTERPOLATION, is_looping, get_loop_keyframes, get_billboard, look_at };
