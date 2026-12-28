/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const crypto = require('crypto');
const recorder = require('../../export-recorder');
const BufferWrapper = require('../../buffer');
const GLBWriter = require('./GLBWriter');
const MeshCounter = require('../MeshCounter');
const { mat4_multiply, mat4_from_quat_trs } = require('../Transforms');

const ARRAY_BUFFER = 0x8892;
const ELEMENT_ARRAY_BUFFER = 0x8893;
const CLAMP_TO_EDGE = 0x812F;

const COMPONENTS = new Map([[0x1401, Uint8Array], [0x1403, Uint16Array], [0x1405, Uint32Array], [0x1406, Float32Array]]);
const [UNSIGNED_SHORT, UNSIGNED_INT, FLOAT] = [0x1403, 0x1405, 0x1406];

// the most vertices that 16-bit indices can be used for, as the highest index is not allowed.
const MAX_SHORT_VERTICES = 0xFFFF;

const MAX_FILE_SIZE = 0xFFFFFFFF;

/**
 * An image which is embedded in the file.
 * @typedef {object} SceneImage
 * @property {string} name
 * @property {Buffer} data - PNG
 */

/**
 * What objects of a scene look like.
 * @typedef {object} SceneMesh
 * @property {string} name
 * @property {Float32Array} positions
 * @property {Float32Array} normals
 * @property {Float32Array} [uvs]
 * @property {Array<{ indices: ArrayLike<number>, material?: object, image?: SceneImage, is_clamped?: boolean }>} parts - One for
 * each material, which is the one of a glTF file without its texture. Images repeat, unless they are clamped.
 */

/**
 * Get a function which adds numbers to names that have been used before. Most software has a single list of
 * the meshes, materials and images of all files, and would replace those with the same name.
 * @returns {function(string): string}
 */
const create_unique_names = () => {
	const known = new Set();
	return name => {
		let unique = name;
		for (let i = 2; known.has(unique.toLowerCase()); i++)
			unique = name + '_' + i;

		known.add(unique.toLowerCase());
		return unique;
	};
};

/**
 * Get a digest of an image, which is the same for all with the same content.
 * @param {Buffer} data
 * @returns {string}
 */
const get_image_key = data => crypto.createHash('sha1').update(data).digest('base64');

/**
 * Read what a model looks like from the .glb file that GLTFWriter creates for it. Its skeleton is left out.
 * @param {Buffer} glb
 * @param {string} name
 * @param {function(Buffer): Buffer} [get_image] - Can return another copy of an image, which it has from elsewhere
 * @returns {SceneMesh|null} null if it has no surfaces
 */
const read_model = (glb, name, get_image = data => Buffer.from(data)) => {
	const json_end = 20 + glb.readUInt32LE(12);
	const root = JSON.parse(glb.toString('utf8', 20, json_end));
	const binary = glb.subarray(json_end + 8);

	const read_view = ({ byteOffset = 0, byteLength }) => binary.subarray(byteOffset, byteOffset + byteLength);
	const read_accessor = (index) => {
		const { bufferView, componentType } = root.accessors[index];
		const data = read_view(root.bufferViews[bufferView]);

		// numbers have to be aligned, which they are not always in the file.
		return new (COMPONENTS.get(componentType))(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
	};

	const primitives = (root.meshes ?? []).flatMap(mesh => mesh.primitives);
	if (primitives.length === 0)
		return null;

	// the surfaces of a model all have the same vertices.
	const { POSITION, NORMAL, TEXCOORD_0 } = primitives[0].attributes;

	const images = (root.images ?? []).map(({ bufferView }, i) => ({
		name: root.materials[i].name,
		data: get_image(read_view(root.bufferViews[bufferView]))
	}));

	const parts = Map.groupBy(primitives, ({ material }) => material);
	return {
		name,
		positions: read_accessor(POSITION),
		normals: read_accessor(NORMAL),
		uvs: TEXCOORD_0 === undefined ? undefined : read_accessor(TEXCOORD_0),
		parts: [...parts].map(([index, surfaces]) => {
			const { pbrMetallicRoughness: { baseColorTexture, ...pbrMetallicRoughness } = {}, ...material } = root.materials?.[index] ?? {};
			return {
				indices: surfaces.flatMap(({ indices }) => Array.from(read_accessor(indices))),
				material: index === undefined ? undefined : { ...material, pbrMetallicRoughness },
				image: baseColorTexture && images[root.textures[baseColorTexture.index].source]
			};
		})
	};
};

/**
 * Writes many objects to a single .glb file. Those which look the same share a mesh, and meshes
 * share their materials and images. Positions are written as they are, with Y pointing up.
 */
class GLBSceneWriter {
	/**
	 * @param {string} name
	 * @param {object} [extras] - Properties for whoever uses the file
	 */
	constructor(name, extras) {
		this.views = [];
		this.chunks = [];
		this.size = 0;

		this.accessors = [];
		this.images = [];
		this.textures = [];
		this.materials = [];
		this.meshes = [];
		this.nodes = [{ name, extras }];

		this.positions = [];
		this.known_images = new Map();
		this.known_textures = new Map();
		this.known_materials = new Map();
		this.get_image_name = create_unique_names();
		this.get_material_name = create_unique_names();
		this.get_mesh_name = create_unique_names();
	}

	/**
	 * @private
	 * @param {Buffer|TypedArray} data
	 * @param {number} [target]
	 * @returns {number}
	 */
	_add_view(data, target) {
		const padding = (4 - this.size % 4) % 4;
		if (padding > 0)
			this.chunks.push(Buffer.alloc(padding));

		this.size += padding;
		this.views.push({ buffer: 0, byteOffset: this.size, byteLength: data.byteLength, target });
		this.chunks.push(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
		this.size += data.byteLength;
		return this.views.length - 1;
	}

	/**
	 * @private
	 * @param {TypedArray} values
	 * @param {number} componentType
	 * @param {string} type
	 * @param {number} count
	 * @param {number} target
	 * @param {{ min: number[], max: number[] }} [range]
	 * @returns {number}
	 */
	_add_accessor(values, componentType, type, count, target, range) {
		return this.accessors.push({ bufferView: this._add_view(values, target), componentType, count, type, ...range }) - 1;
	}

	/**
	 * @private
	 * @param {SceneImage} image
	 * @param {boolean} is_clamped
	 * @returns {number}
	 */
	_add_texture({ name, data }, is_clamped) {
		const image_key = get_image_key(data);
		if (!this.known_images.has(image_key))
			this.known_images.set(image_key, this.images.push({ name: this.get_image_name(name), mimeType: 'image/png', bufferView: this._add_view(data) }) - 1);

		const source = this.known_images.get(image_key);
		const key = source + ':' + is_clamped;
		if (!this.known_textures.has(key))
			this.known_textures.set(key, this.textures.push({ source, sampler: is_clamped ? 0 : undefined }) - 1);

		return this.known_textures.get(key);
	}

	/**
	 * @private
	 * @param {{ material?: object, image?: SceneImage, is_clamped?: boolean }} part
	 * @returns {number|undefined}
	 */
	_add_material({ material, image, is_clamped = false }) {
		if (material === undefined)
			return undefined;

		const { name, pbrMetallicRoughness, ...others } = material;
		const baseColorTexture = image && { index: this._add_texture(image, is_clamped) };
		const result = { pbrMetallicRoughness: { ...pbrMetallicRoughness, baseColorTexture }, ...others };

		const key = JSON.stringify(result);
		if (!this.known_materials.has(key))
			this.known_materials.set(key, this.materials.push({ name: this.get_material_name(name), ...result }) - 1);

		return this.known_materials.get(key);
	}

	/**
	 * Add something that objects can look like.
	 * @param {SceneMesh} mesh
	 * @returns {number} for add_node()
	 */
	add_mesh({ name, positions, normals, uvs, parts }) {
		const count = positions.length / 3;
		const range = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
		for (let i = 0; i < positions.length; i++) {
			range.min[i % 3] = Math.min(range.min[i % 3], positions[i]);
			range.max[i % 3] = Math.max(range.max[i % 3], positions[i]);
		}

		const attributes = {
			POSITION: this._add_accessor(positions, FLOAT, 'VEC3', count, ARRAY_BUFFER, range),
			NORMAL: this._add_accessor(normals, FLOAT, 'VEC3', count, ARRAY_BUFFER),
			TEXCOORD_0: uvs && this._add_accessor(uvs, FLOAT, 'VEC2', count, ARRAY_BUFFER)
		};

		const [IndexArray, index_type] = count <= MAX_SHORT_VERTICES ? [Uint16Array, UNSIGNED_SHORT] : [Uint32Array, UNSIGNED_INT];
		this.positions.push(positions);
		return this.meshes.push({
			name: this.get_mesh_name(name),
			primitives: parts.map(part => ({
				attributes,
				indices: this._add_accessor(IndexArray.from(part.indices), index_type, 'SCALAR', part.indices.length, ELEMENT_ARRAY_BUFFER),
				material: this._add_material(part)
			}))
		}) - 1;
	}

	/**
	 * Add an object, or something to group others with if it has no mesh.
	 * @param {object} node
	 * @param {string} node.name
	 * @param {number} [node.mesh]
	 * @param {number} [node.parent] - Another node that it moves with
	 * @param {number[]} [node.translation]
	 * @param {number[]} [node.rotation] - Quaternion with its real part last
	 * @param {number} [node.scale]
	 * @param {object} [node.extras] - Properties for whoever uses the file
	 * @returns {number}
	 */
	add_node({ name, mesh, parent = 0, translation, rotation, scale = 1, extras }) {
		const index = this.nodes.push({ name, mesh, translation, rotation, scale: scale === 1 ? undefined : [scale, scale, scale], extras }) - 1;
		(this.nodes[parent].children ??= []).push(index);
		return index;
	}

	/**
	 * Get numbers about what is in the file, where each object counts even if it shares its mesh.
	 * @private
	 * @returns {object}
	 */
	_get_contents() {
		const counter = new MeshCounter();
		const matrices = [];
		let objects = 0;

		const add = (index, parent) => {
			const { mesh, translation = [0, 0, 0], rotation = [0, 0, 0, 1], scale = [1, 1, 1], children = [] } = this.nodes[index];
			const matrix = matrices[index] = new Float64Array(16);
			mat4_from_quat_trs(matrix, translation, rotation, scale);
			if (parent !== undefined)
				mat4_multiply(matrix, parent, matrix);

			if (mesh !== undefined) {
				const positions = this.positions[mesh];
				const placed = new Float64Array(positions.length);
				for (let i = 0; i < positions.length; i += 3) {
					for (let axis = 0; axis < 3; axis++)
						placed[i + axis] = matrix[axis] * positions[i] + matrix[axis + 4] * positions[i + 1] + matrix[axis + 8] * positions[i + 2] + matrix[axis + 12];
				}

				objects++;
				counter.add_points(placed, this.meshes[mesh].primitives.reduce((sum, { indices }) => sum + this.accessors[indices].count / 3, 0));
			}

			for (const child of children)
				add(child, matrix);
		};

		add(0);
		return { triangles: counter.triangles, objects, materials: this.materials.length, bounds: counter.get_bounds() };
	}

	/**
	 * @param {string} out
	 */
	async write(out) {
		const get_list = list => list.length > 0 ? list : undefined;

		const root = {
			// the Blender extension has Blender itself import everything that is not from "wow.export", as it only
			// expects a single model in these. Blender can read this completely.
			asset: { version: '2.0', generator: 'WowExport-Blender v' + nw.App.manifest.version },
			scene: 0,
			scenes: [{ name: this.nodes[0].name, nodes: [0] }],
			nodes: this.nodes,
			meshes: get_list(this.meshes),
			materials: get_list(this.materials),
			textures: get_list(this.textures),
			images: get_list(this.images),
			samplers: this.textures.some(({ sampler }) => sampler !== undefined) ? [{ wrapS: CLAMP_TO_EDGE, wrapT: CLAMP_TO_EDGE }] : undefined,
			accessors: get_list(this.accessors),
			bufferViews: get_list(this.views),
			buffers: [{ byteLength: this.size }]
		};

		const json = JSON.stringify(root);
		if (this.size + json.length > MAX_FILE_SIZE)
			throw new Error('Everything together is more than the 4 GB which .glb files can have.');

		await new GLBWriter(json, new BufferWrapper(Buffer.concat(this.chunks, this.size))).pack().writeToFile(out);

		const get_names = mode => this.materials.filter(({ alphaMode }) => alphaMode === mode).map(({ name }) => name);
		recorder.add_see_through({ blended: get_names('BLEND'), cut_out: get_names('MASK') });
		recorder.add_contents(out, () => this._get_contents());
	}
}

module.exports = { GLBSceneWriter, get_image_key, read_model };
