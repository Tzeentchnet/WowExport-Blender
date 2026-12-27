/*!
	Part of wow.export (https://github.com/Kruithne/wow.export), License: MIT
	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */

/** Camera of previews. The map viewer has its own, which works differently. */
class PerspectiveCamera {
	constructor(fov, aspect, near, far) {
		this.fov = fov;
		this.aspect = aspect;
		this.near = near;
		this.far = far;

		this.orthographic = false;
		this.ortho_size = 5;

		this.position = [0, 0, 5];
		this.target = [0, 0, 0];
		this.up = [0, 1, 0];

		this.view_matrix = new Float32Array(16);
		this.projection_matrix = new Float32Array(16);

		this.update_projection();
		this.update_view();
	}

	update_projection() {
		if (this.orthographic) {
			this.update_projection_ortho();
			return;
		}

		const f = 1.0 / Math.tan(this.fov * 0.5 * Math.PI / 180);
		const nf = 1 / (this.near - this.far);

		this.projection_matrix[0] = f / this.aspect;
		this.projection_matrix[1] = 0;
		this.projection_matrix[2] = 0;
		this.projection_matrix[3] = 0;
		this.projection_matrix[4] = 0;
		this.projection_matrix[5] = f;
		this.projection_matrix[6] = 0;
		this.projection_matrix[7] = 0;
		this.projection_matrix[8] = 0;
		this.projection_matrix[9] = 0;
		this.projection_matrix[10] = (this.far + this.near) * nf;
		this.projection_matrix[11] = -1;
		this.projection_matrix[12] = 0;
		this.projection_matrix[13] = 0;
		this.projection_matrix[14] = 2 * this.far * this.near * nf;
		this.projection_matrix[15] = 0;
	}

	update_projection_ortho() {
		const t = this.ortho_size;
		const r = t * this.aspect;
		const nf = 1 / (this.near - this.far);

		this.projection_matrix.fill(0);
		this.projection_matrix[0] = 1 / r;
		this.projection_matrix[5] = 1 / t;
		this.projection_matrix[10] = 2 * nf;
		this.projection_matrix[14] = (this.far + this.near) * nf;
		this.projection_matrix[15] = 1;
	}

	update_view() {
		const px = this.position[0], py = this.position[1], pz = this.position[2];
		const tx = this.target[0], ty = this.target[1], tz = this.target[2];
		const ux = this.up[0], uy = this.up[1], uz = this.up[2];

		// forward
		let fx = px - tx, fy = py - ty, fz = pz - tz;
		let fl = Math.sqrt(fx * fx + fy * fy + fz * fz);
		if (fl > 0) { fx /= fl; fy /= fl; fz /= fl; }

		// right = up x forward
		let rx = uy * fz - uz * fy;
		let ry = uz * fx - ux * fz;
		let rz = ux * fy - uy * fx;
		let rl = Math.sqrt(rx * rx + ry * ry + rz * rz);
		if (rl > 0) { rx /= rl; ry /= rl; rz /= rl; }

		// up = forward x right
		const nux = fy * rz - fz * ry;
		const nuy = fz * rx - fx * rz;
		const nuz = fx * ry - fy * rx;

		this.view_matrix[0] = rx;
		this.view_matrix[1] = nux;
		this.view_matrix[2] = fx;
		this.view_matrix[3] = 0;
		this.view_matrix[4] = ry;
		this.view_matrix[5] = nuy;
		this.view_matrix[6] = fy;
		this.view_matrix[7] = 0;
		this.view_matrix[8] = rz;
		this.view_matrix[9] = nuz;
		this.view_matrix[10] = fz;
		this.view_matrix[11] = 0;
		this.view_matrix[12] = -(rx * px + ry * py + rz * pz);
		this.view_matrix[13] = -(nux * px + nuy * py + nuz * pz);
		this.view_matrix[14] = -(fx * px + fy * py + fz * pz);
		this.view_matrix[15] = 1;
	}

	lookAt(x, y, z) {
		this.target[0] = x;
		this.target[1] = y;
		this.target[2] = z;
		this.update_view();
	}

	setPosition(x, y, z) {
		this.position[0] = x;
		this.position[1] = y;
		this.position[2] = z;
		this.update_view();
	}
}

module.exports = PerspectiveCamera;
