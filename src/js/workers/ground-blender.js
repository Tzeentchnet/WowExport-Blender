/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// Blends the ground textures of map tiles in another thread, which GroundBlender.js starts.
// Workers are not part of the bundle: every file which this one needs has to be in the `include`
// of each release build in build.json, so they can't need much. This is why it has its own reader.
const { parentPort, workerData } = require('worker_threads');
const ADTLoader = require('../3D/loaders/ADTLoader');
const TEXLoader = require('../3D/loaders/TEXLoader');

const TILE_REPEAT = 8;
const CHUNK_RES = 64;
const ATLAS_RES = CHUNK_RES * 16;

// what a chunk looks like so far while its layers are blended. not rounded until all of them are.
const CHUNK_COLORS = new Float64Array(CHUNK_RES * CHUNK_RES * 3);

const SAMPLE_POSITIONS = new Map();

/**
 * What the loaders above need of BufferWrapper, which would need many other files.
 */
class Reader {
	/**
	 * @param {Uint8Array} data
	 */
	constructor(data) {
		this._data = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
		this.offset = 0;
	}

	get remainingBytes() {
		return this._data.length - this.offset;
	}

	seek(offset) {
		if (offset < 0 || offset > this._data.length)
			throw new Error('seek() offset out of bounds ' + offset + ' ! ' + this._data.length);

		this.offset = offset;
	}

	move(offset) {
		this.seek(this.offset + offset);
	}

	_read(read, size, count) {
		if (count === undefined) {
			const value = read.call(this._data, this.offset);
			this.offset += size;
			return value;
		}

		return Array.from({ length: count }, () => this._read(read, size));
	}

	readUInt8(count) {
		return this._read(Buffer.prototype.readUInt8, 1, count);
	}

	readUInt32LE(count) {
		return this._read(Buffer.prototype.readUInt32LE, 4, count);
	}

	readInt32LE(count) {
		return this._read(Buffer.prototype.readInt32LE, 4, count);
	}

	readFloatLE(count) {
		return this._read(Buffer.prototype.readFloatLE, 4, count);
	}

	/**
	 * Unlike that of BufferWrapper, this is always a view of the data and never a copy.
	 * @param {number} length
	 * @returns {Buffer}
	 */
	readBuffer(length) {
		const start = this.offset;
		this.move(length);
		return this._data.subarray(start, this.offset);
	}
}

/**
 * Get which pixels of a texture are used along one side of a chunk.
 * @param {number} size Width or height of the texture.
 * @returns {Uint32Array}
 */
const get_sample_positions = (size) => {
	let positions = SAMPLE_POSITIONS.get(size);
	if (!positions) {
		positions = Uint32Array.from({ length: CHUNK_RES }, (_, i) => Math.floor((i / CHUNK_RES) * TILE_REPEAT * size) % size);
		SAMPLE_POSITIONS.set(size, positions);
	}

	return positions;
};

/**
 * Blend the layers of a chunk into the image of its tile.
 * @param {Uint8Array} atlas
 * @param {number} row
 * @param {number} column
 * @param {{ layers: object[], alphaLayers: Uint8Array[] }} chunk
 * @param {number[]} diffuse_ids
 * @param {TEXLoader} textures
 */
const blend_chunk = (atlas, row, column, chunk, diffuse_ids, textures) => {
	const layers = chunk.layers;
	const colors = CHUNK_COLORS.fill(0);

	for (let li = 0; li < layers.length; li++) {
		const tex = textures.get_texture(diffuse_ids[layers[li].textureId]);
		const alpha = li > 0 ? chunk.alphaLayers?.[li] : null;
		if (!tex || (li > 0 && !alpha))
			continue;

		const { pixels, width } = tex;
		const columns = get_sample_positions(width);
		const rows = get_sample_positions(tex.height);

		for (let py = 0, i = 0, ofs = 0; py < CHUNK_RES; py++) {
			const row_start = rows[py] * width;

			for (let px = 0; px < CHUNK_RES; px++, i++, ofs += 3) {
				const ti = (row_start + columns[px]) * 4;

				if (li === 0) {
					colors[ofs] = pixels[ti];
					colors[ofs + 1] = pixels[ti + 1];
					colors[ofs + 2] = pixels[ti + 2];
				} else if (alpha[i] > 0) {
					const a = alpha[i] / 255;
					colors[ofs] += (pixels[ti] - colors[ofs]) * a;
					colors[ofs + 1] += (pixels[ti + 1] - colors[ofs + 1]) * a;
					colors[ofs + 2] += (pixels[ti + 2] - colors[ofs + 2]) * a;
				}
			}
		}
	}

	for (let py = 0, ofs = 0; py < CHUNK_RES; py++) {
		let dst = ((row * CHUNK_RES + py) * ATLAS_RES + column * CHUNK_RES) * 4;

		for (let px = 0; px < CHUNK_RES; px++, ofs += 3, dst += 4) {
			atlas[dst] = colors[ofs];
			atlas[dst + 1] = colors[ofs + 1];
			atlas[dst + 2] = colors[ofs + 2];
			atlas[dst + 3] = 255;
		}
	}
};

/**
 * Blend the ground textures of a tile into a single image.
 * @param {Uint8Array} data Contents of its _tex0.adt file.
 * @param {number} wdt_flags
 * @param {TEXLoader} textures
 * @returns {Uint8Array|null} RGBA with 1024 x 1024 pixels, or null if the tile has no textures.
 */
const blend_tile = (data, wdt_flags, textures) => {
	const adt = new ADTLoader(new Reader(data));
	adt.loadTex({ flags: wdt_flags });

	const diffuse_ids = adt.diffuseTextureFileDataIDs;
	if (!diffuse_ids)
		return null;

	const atlas = new Uint8Array(ATLAS_RES * ATLAS_RES * 4);

	for (let row = 0; row < 16; row++) {
		for (let column = 0; column < 16; column++) {
			const chunk = adt.texChunks[row * 16 + column];
			if (chunk?.layers?.length > 0)
				blend_chunk(atlas, row, column, chunk, diffuse_ids, textures);
		}
	}

	return atlas;
};

// tests also use this file directly
if (parentPort) {
	const textures = new TEXLoader(new Reader(workerData.textures));
	textures.load();

	parentPort.on('message', ({ id, data }) => {
		try {
			const atlas = blend_tile(data, workerData.wdt_flags, textures);
			parentPort.postMessage({ id, atlas }, atlas ? [atlas.buffer] : []);
		} catch (e) {
			parentPort.postMessage({ id, error: e.message });
		}
	});
}

module.exports = { Reader, blend_chunk, blend_tile };
