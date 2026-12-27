/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const ALPHA_SIZE = 64 * 64;
const CELLS_PER_CHUNK = 8 * 8;

/**
 * Describes the terrain of one or several map tiles, or of a part of them: how high it is, what it is
 * painted with, and what of it is below water.
 */
class TerrainSummary {
	constructor() {
		this.chunks = 0;
		this.min_height = Infinity;
		this.max_height = -Infinity;

		/** @type {Map<number, number>} parts of chunks by the file data ID of their texture */
		this.textures = new Map();

		/** @type {Map<number, number>} parts of chunks by the type of liquid */
		this.liquids = new Map();
	}

	/**
	 * Add the terrain of a tile.
	 * @param {ADTLoader} root
	 * @param {ADTLoader} tex
	 * @param {Set<number>} [selection] - Indexes of the chunks to add, which are all of them if left out
	 */
	add(root, tex, selection) {
		for (const [index, chunk] of root.chunks.entries()) {
			if (!chunk?.vertices || (selection !== undefined && !selection.has(index)))
				continue;

			this.chunks++;
			for (const height of chunk.vertices) {
				this.min_height = Math.min(this.min_height, chunk.position[2] + height);
				this.max_height = Math.max(this.max_height, chunk.position[2] + height);
			}

			this._add_textures(tex.texChunks[index], tex.diffuseTextureFileDataIDs ?? []);
			this._add_liquids(chunk, root.liquidChunks?.[index]?.instances ?? []);
		}
	}

	/**
	 * Get how much of the terrain each texture covers, starting with the largest part.
	 * @returns {Array<{ id: number, coverage: number }>} coverage is from 0 to 1
	 */
	get_textures() {
		return this._get_coverage(this.textures);
	}

	/**
	 * Get how much of the terrain is below each type of liquid, starting with the largest part.
	 * @returns {Array<{ id: number, coverage: number }>} coverage is from 0 to 1
	 */
	get_liquids() {
		return this._get_coverage(this.liquids);
	}

	_get_coverage(parts) {
		return [...parts].map(([id, amount]) => ({ id, coverage: amount / this.chunks })).sort((a, b) => b.coverage - a.coverage);
	}

	/**
	 * Layers are blended the same way as in the game, except that some textures also use their own height for it.
	 * @private
	 */
	_add_textures({ layers = [], alphaLayers = [] } = {}, texture_ids) {
		const amounts = new Array(layers.length).fill(0);
		for (let i = 0; i < ALPHA_SIZE; i++) {
			let sum = 0;
			for (let layer = 1; layer < layers.length; layer++)
				sum += alphaLayers[layer]?.[i] ?? 0;

			// the first layer has what the others leave of it.
			const total = Math.max(sum, 255);
			for (let layer = 0; layer < layers.length; layer++)
				amounts[layer] += (layer === 0 ? total - sum : alphaLayers[layer]?.[i] ?? 0) / total;
		}

		for (const [layer, { textureId }] of layers.entries())
			add_to(this.textures, texture_ids[textureId], amounts[layer] / ALPHA_SIZE);
	}

	/**
	 * Liquids are flat squares, of which large parts can be below the ground.
	 * @private
	 */
	_add_liquids({ position, vertices }, instances) {
		const cells = new Map();
		for (const { liquidType, xOffset, yOffset, width, height, bitmap, vertexData, minHeightLevel, maxHeightLevel } of instances) {
			for (let i = 0; i < width * height; i++) {
				// cells past the end of the bitmap are visible.
				if (i >> 3 < bitmap.length && (bitmap[i >> 3] >> (i & 7) & 1) === 0)
					continue;

				const x = i % width;
				const y = Math.floor(i / width);
				const corner = y * (width + 1) + x;
				const level = Math.max(...[corner, corner + 1, corner + width + 1, corner + width + 2].map(index => vertexData.height?.[index] ?? (minHeightLevel + maxHeightLevel) / 2));

				// there are 9 vertices at the corners of cells, followed by 8 in the middle of them.
				const row = yOffset + y;
				const column = xOffset + x;
				if (level > position[2] + vertices[row * 17 + 9 + column])
					cells.set(row * 8 + column, liquidType);
			}
		}

		for (const type of cells.values())
			add_to(this.liquids, type, 1 / CELLS_PER_CHUNK);
	}
}

const add_to = (map, key, amount) => map.set(key, (map.get(key) ?? 0) + amount);

module.exports = TerrainSummary;
