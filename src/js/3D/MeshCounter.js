/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
/**
 * Counts what files with models have, as whoever exported them may not be able to look at them.
 */
class MeshCounter {
	constructor() {
		this.triangles = 0;
		this.min = [Infinity, Infinity, Infinity];
		this.max = [-Infinity, -Infinity, -Infinity];
	}

	/**
	 * Add the triangles of a mesh.
	 * @param {ArrayLike<number>} vertices - Three numbers for each, with Y pointing up. Those which no triangle uses do not count.
	 * @param {ArrayLike<number>} triangles - Indices of the vertices
	 * @param {number} [offset] - Added to each index
	 */
	add(vertices, triangles, offset = 0) {
		const { min, max } = this;
		this.triangles += triangles.length / 3;

		for (let i = 0; i < triangles.length; i++) {
			const vertex = (triangles[i] + offset) * 3;
			for (let axis = 0; axis < 3; axis++) {
				const value = vertices[vertex + axis];
				if (value < min[axis])
					min[axis] = value;

				if (value > max[axis])
					max[axis] = value;
			}
		}
	}

	/**
	 * Add triangles without knowing which vertices they have, for objects that share a mesh.
	 * @param {ArrayLike<number>} vertices - Like in add(), but all of them count
	 * @param {number} triangles - How many there are
	 */
	add_points(vertices, triangles) {
		this.triangles += triangles;
		for (let i = 0; i < vertices.length; i++) {
			this.min[i % 3] = Math.min(this.min[i % 3], vertices[i]);
			this.max[i % 3] = Math.max(this.max[i % 3], vertices[i]);
		}
	}

	/**
	 * Get the space that everything takes, the way that it is in Blender, where Z points up.
	 * @param {number} [scale]
	 * @returns {{ min: number[], max: number[] }|undefined} undefined without any triangles
	 */
	get_bounds(scale = 1) {
		if (this.triangles === 0)
			return undefined;

		const [min, max] = [this.min, this.max].map(corner => corner.map(value => value * scale));
		return { min: [min[0], 0 - max[2], min[1]], max: [max[0], 0 - min[2], max[1]] };
	}
}

module.exports = MeshCounter;
