/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const constants = require('../constants');
const { is_hidden_tile } = require('../wow/LiquidTypes');

const TILE_SIZE = constants.GAME.TILE_SIZE;

// Liquids are squares of this size, both on map tiles and in buildings.
const SQUARE_SIZE = TILE_SIZE / 16 / 8;

/**
 * The surface of a liquid, with Y pointing up.
 * @typedef {object} LiquidSurface
 * @property {number} type - ID in the LiquidType table
 * @property {number[]} positions - Three numbers for each vertex
 * @property {number[]} indices - Of its triangles, which face up
 */

/**
 * Get the liquids of a map tile, joined by their type.
 * @param {object[]} chunks - ADTLoader.chunks
 * @param {Array<{ instances?: object[] }|undefined>} liquid_chunks - ADTLoader.liquidChunks, without those to leave out
 * @returns {LiquidSurface[]} where they are on the map
 */
const get_tile_liquids = (chunks, liquid_chunks = []) => {
	const surfaces = new Map();
	for (const [chunk_index, liquid_chunk] of liquid_chunks.entries()) {
		const [north, west] = chunks[chunk_index].position;

		for (const { liquidType: type, width, height, xOffset, yOffset, vertexData, bitmap } of liquid_chunk?.instances?.filter(instance => instance) ?? []) {
			const heights = vertexData?.height;
			const row_length = width + 1;
			if (!(heights?.length >= row_length * (height + 1)))
				continue;

			if (!surfaces.has(type))
				surfaces.set(type, { type, positions: [], indices: [] });

			const { positions, indices } = surfaces.get(type);
			const first = positions.length / 3;

			for (let row = 0; row <= height; row++) {
				for (let column = 0; column <= width; column++)
					positions.push(west - (column + xOffset) * SQUARE_SIZE, heights[row * row_length + column], north - (row + yOffset) * SQUARE_SIZE);
			}

			for (let square = 0; square < width * height; square++) {
				// without a bitmap, all of them have liquid.
				const bits = bitmap?.[square >> 3];
				if (bits !== undefined && !(bits & (1 << (square & 7))))
					continue;

				const corner = first + Math.floor(square / width) * row_length + square % width;
				indices.push(corner, corner + row_length, corner + 1, corner + 1, corner + row_length, corner + row_length + 1);
			}
		}
	}

	return [...surfaces.values()].filter(({ indices }) => indices.length > 0);
};

/**
 * Get the liquid of a part of a building.
 * @param {{ corner: number[], vertX: number, vertY: number, tileX: number, tileY: number, vertices: Array<{ height: number }>, tiles: number[] }} liquid - WMOLoader.liquid of a group
 * @returns {{ positions: number[], indices: number[] }} relative to the building
 */
const get_building_liquid = ({ corner, vertX, vertY, tileX, tileY, vertices, tiles }) => {
	const positions = [];
	for (let y = 0; y < vertY; y++) {
		for (let x = 0; x < vertX; x++)
			positions.push(corner[0] + x * SQUARE_SIZE, vertices[y * vertX + x].height, -(corner[1] + y * SQUARE_SIZE));
	}

	const indices = [];
	for (let y = 0; y < tileY; y++) {
		for (let x = 0; x < tileX; x++) {
			if (is_hidden_tile(tiles[y * tileX + x]))
				continue;

			const first = y * vertX + x;
			indices.push(first, first + 1, first + vertX, first + 1, first + vertX + 1, first + vertX);
		}
	}

	return { positions, indices };
};

module.exports = { get_tile_liquids, get_building_liquid };
