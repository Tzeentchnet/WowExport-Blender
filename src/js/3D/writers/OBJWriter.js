/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>
	License: MIT

	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */
const path = require('path');
const constants = require('../../constants');
const generics = require('../../generics');
const recorder = require('../../export-recorder');
const staging = require('../../staging');
const FileWriter = require('../../file-writer');
const MeshCounter = require('../MeshCounter');

const PACKED_MAGIC = Buffer.from('WOWMESH1', 'latin1');

class OBJWriter {
	/**
	 * Construct a new OBJWriter instance.
	 * @param {string} out Output path to write to.
	 */
	constructor(out) {
		this.out = out;

		this.verts = [];
		this.normals = [];
		this.uvs = [];
		this.colors = null;
		this.flip_uvs = false;

		this.meshes = [];
		this.name = 'Mesh';

		// track vertex offsets for appending additional models
		this.vertex_offset = 0;
	}
	
	/**
	 * Set the name of the material library.
	 * @param {string} name 
	 */
	setMaterialLibrary(name) {
		this.mtl = name;
	}

	/**
	 * Set the name of this model.
	 * @param {string} name 
	 */
	setName(name) {
		this.name = name;
	}

	/**
	 * Set the vertex array for this writer.
	 * @param {Array} verts 
	 */
	setVertArray(verts) {
		this.verts = verts;
	}

	/**
	 * Set the normals array for this writer.
	 * @param {Array} normals 
	 */
	setNormalArray(normals) {
		this.normals = normals;
	}

	/**
	 * Add a UV array for this writer.
	 * @param {Array} uv 
	 */
	addUVArray(uv) {
		this.uvs.push(uv);
	}

	/**
	 * Set the vertex color array (RGBA floats, 4 per vertex).
	 * @param {Array} colors
	 */
	setColorArray(colors) {
		this.colors = colors;
	}

	/**
	 * Add a mesh to this writer.
	 * @param {string} name
	 * @param {Array} triangles
	 * @param {string} matName
	 */
	addMesh(name, triangles, matName) {
		this.meshes.push({ name, triangles, matName, vertexOffset: this.vertex_offset });
	}

	/**
	 * Append additional geometry from another model.
	 * Call this after setting base model data and adding its meshes.
	 * @param {Float32Array|Array} verts - vertex array (x,y,z triplets)
	 * @param {Float32Array|Array} normals - normal array (x,y,z triplets)
	 * @param {Array<Float32Array|Array>} uvArrays - array of UV arrays
	 */
	appendGeometry(verts, normals, uvArrays) {
		// calculate current vertex count before appending
		const current_vertex_count = this.verts.length / 3;
		this.vertex_offset = current_vertex_count;

		// append vertices
		if (verts) {
			if (Array.isArray(this.verts))
				this.verts = [...this.verts, ...verts];
			else
				this.verts = Float32Array.from([...this.verts, ...verts]);
		}

		// append normals
		if (normals) {
			if (Array.isArray(this.normals))
				this.normals = [...this.normals, ...normals];
			else
				this.normals = Float32Array.from([...this.normals, ...normals]);
		}

		// append uvs (match layer count)
		if (uvArrays) {
			for (let i = 0; i < uvArrays.length; i++) {
				if (i >= this.uvs.length)
					this.uvs.push([]);

				const uv = uvArrays[i];
				if (uv) {
					if (Array.isArray(this.uvs[i]))
						this.uvs[i] = [...this.uvs[i], ...uv];
					else
						this.uvs[i] = Float32Array.from([...this.uvs[i], ...uv]);
				}
			}
		}
	}

	/**
	 * Get the contents of this OBJ in a binary form, which is only understood by our Blender extension.
	 * After the magic value and the size of the header, there is a JSON header followed by the arrays.
	 * @returns {Buffer}
	 */
	pack() {
		const count = this.verts.length / 3;
		const has_normals = count > 0 && this.normals.length === count * 3;
		const has_colors = this.colors?.length === count * 4;
		const uvs = this.uvs.filter(uv => uv.length === count * 2);

		const header = Buffer.from(JSON.stringify({
			mtllib: this.mtl ?? null,
			vertices: count,
			normals: has_normals,
			colors: has_colors,
			uvs: uvs.length,
			groups: this.meshes.map(mesh => ({
				name: String(mesh.name),
				material: mesh.matName || null,
				triangles: mesh.triangles.length / 3
			}))
		}), 'utf8');

		const header_size = Buffer.alloc(4);
		header_size.writeUInt32LE(header.length);

		const parts = [PACKED_MAGIC, header_size, header];
		const add = (array) => parts.push(Buffer.from(array.buffer, array.byteOffset, array.byteLength));

		add(Float32Array.from(this.verts));
		if (has_normals)
			add(Float32Array.from(this.normals));

		if (has_colors)
			add(Float32Array.from(this.colors));

		for (const uv of uvs)
			add(Float32Array.from(uv, (value, i) => this.flip_uvs && i % 2 === 1 ? 1 - value : value));

		for (const mesh of this.meshes) {
			const offset = mesh.vertexOffset || 0;
			add(Uint32Array.from(mesh.triangles, index => index + offset));
		}

		return Buffer.concat(parts);
	}

	/**
	 * Get the vertices used by any mesh (accounting for vertex offsets from appended geometry).
	 * @returns {Set<number>}
	 */
	_getUsedIndices() {
		const used = new Set();
		for (const mesh of this.meshes) {
			const offset = mesh.vertexOffset || 0;
			for (const index of mesh.triangles)
				used.add(index + offset);
		}

		return used;
	}

	/**
	 * Get which vertices the file has, in order. Unused ones are only kept in files for Blender.
	 * @returns {number[]}
	 */
	getVertexIndices() {
		const indices = Array.from({ length: this.verts.length / 3 }, (_, i) => i);
		if (staging.contains(this.out))
			return indices;

		const used = this._getUsedIndices();
		return indices.filter(index => used.has(index));
	}

	/**
	 * Write the OBJ file (and associated MTLs).
	 * @param {boolean} overwrite
	 */
	async write(overwrite = true) {
		// If overwriting is disabled, check file existence.
		if (!overwrite && await generics.fileExists(this.out))
			return;

		// Blender is able to read our arrays as they are.
		if (staging.contains(this.out)) {
			await staging.write(this.out, this.pack());
			return;
		}

		await generics.createDirectory(path.dirname(this.out));
		const writer = new FileWriter(this.out);

		// Write header.
		await writer.writeLine('# Exported using wow.export v' + constants.VERSION);
		await writer.writeLine('o ' + this.name);

		// Link material library.
		if (this.mtl)
			await writer.writeLine('mtllib ' + this.mtl);

		const usedIndices = this._getUsedIndices();

		const vertMap = new Map();
		const normalMap = new Map();
		const uvMap = new Map();

		// Write verts.
		const verts = this.verts;
		for (let i = 0, j = 0, u = 0, n = verts.length; i < n; j++, i+= 3) {
			if (usedIndices.has(j)) {
				vertMap.set(j, u++);
				await writer.writeLine('v ' + verts[i] + ' ' + verts[i + 1] + ' ' + verts[i + 2]);
			}
		}

		// Write normals.
		const normals = this.normals;
		for (let i = 0, j = 0, u = 0, n = normals.length; i < n; j++, i += 3) {
			if (usedIndices.has(j)) {
				normalMap.set(j, u++);
				await writer.writeLine('vn ' + normals[i] + ' ' + normals[i + 1] + ' ' + normals[i + 2]);
			}
		}

		// Write vertex colors (non-standard, used by wow.export Blender addon).
		if (this.colors) {
			const colors = this.colors;
			for (let i = 0, j = 0, n = colors.length; i < n; j++, i += 4) {
				if (usedIndices.has(j))
					await writer.writeLine('vc ' + colors[i] + ' ' + colors[i + 1] + ' ' + colors[i + 2] + ' ' + colors[i + 3]);
			}
		}

		// Write UVs
		const layerCount = this.uvs.length;
		const hasUV = layerCount > 0;
		if (hasUV) {
			for (let uvIndex = 0; uvIndex < layerCount; uvIndex++) {
				const uv = this.uvs[uvIndex];

				let prefix = 'vt';

				// Use non-standard properties (vt2, vt3, etc) for additional UV layers.
				if (uvIndex > 0)
					prefix += (uvIndex + 1);

				for (let i = 0, j = 0, u = 0, n = uv.length; i < n; j++, i += 2) {
					if (usedIndices.has(j)) {
						// Build the index reference using just the first layer
						// since it will be identical for all other layers.
						if (uvIndex === 0)
							uvMap.set(j, u++);

						const v = this.flip_uvs ? (1 - uv[i + 1]) : uv[i + 1];
						await writer.writeLine(prefix + ' ' + uv[i] + ' ' + v);
					}
				}
			}
		}

		const get_point = (index) => {
			const point = String(vertMap.get(index) + 1);
			const uv = hasUV ? uvMap.get(index) + 1 : '';

			if (normals.length > 0)
				return point + '/' + uv + '/' + (normalMap.get(index) + 1);

			return hasUV ? point + '/' + uv : point;
		};

		// Write meshes.
		for (const mesh of this.meshes) {
			await writer.writeLine('g ' + mesh.name);
			await writer.writeLine('s 1');

			if (mesh.matName)
				await writer.writeLine('usemtl ' + mesh.matName);

			const triangles = mesh.triangles;
			const offset = mesh.vertexOffset || 0;

			for (let i = 0, n = triangles.length; i < n; i += 3) {
				const idxA = triangles[i] + offset;
				const idxB = triangles[i + 1] + offset;
				const idxC = triangles[i + 2] + offset;

				await writer.writeLine('f ' + get_point(idxA) + ' ' + get_point(idxB) + ' ' + get_point(idxC));
			}
		}

		await writer.close();

		recorder.add_contents(this.out, () => {
			const counter = new MeshCounter();
			for (const { triangles, vertexOffset } of this.meshes)
				counter.add(this.verts, triangles, vertexOffset);

			const materials = new Set(this.meshes.flatMap(({ matName }) => matName || []));
			return { triangles: counter.triangles, bounds: counter.get_bounds(), materials: materials.size };
		});
	}
}

module.exports = OBJWriter;