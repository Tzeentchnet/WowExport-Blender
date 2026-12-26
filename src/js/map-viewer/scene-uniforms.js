/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// Light and fog of the map viewer, for shaders which include mpv_light.inc.glsl and mpv_fog.inc.glsl.

const DEFAULT_CAMERA_POS = new Float32Array(3);
const DEFAULT_AMBIENT = new Float32Array([0.5, 0.5, 0.5]);
const DEFAULT_GROUND = new Float32Array([0.35, 0.3, 0.25]);
const DEFAULT_DIRECT = new Float32Array([0.5, 0.475, 0.425]);
const DEFAULT_LIGHT_DIR = new Float32Array([-0.4394, 0.8192, 0.3687]);

/**
 * @param {ShaderProgram} shader
 * @param {{ lighting_enabled: boolean, light_uniforms: object }} [params]
 */
function set_light_uniforms(shader, params) {
	shader.set_uniform_1i('u_lighting_enabled', params?.lighting_enabled !== false ? 1 : 0);

	const lu = params?.light_uniforms;
	if (lu) {
		shader.set_uniform_3fv('u_light_dir', lu.light_dir);
		shader.set_uniform_3fv('u_ambient_color', lu.ambient_color);
		shader.set_uniform_3fv('u_horizon_ambient_color', lu.horizon_ambient_color);
		shader.set_uniform_3fv('u_ground_ambient_color', lu.ground_ambient_color);
		shader.set_uniform_3fv('u_direct_color', lu.direct_color);
	} else {
		shader.set_uniform_3fv('u_light_dir', DEFAULT_LIGHT_DIR);
		shader.set_uniform_3fv('u_ambient_color', DEFAULT_AMBIENT);
		shader.set_uniform_3fv('u_horizon_ambient_color', DEFAULT_AMBIENT);
		shader.set_uniform_3fv('u_ground_ambient_color', DEFAULT_GROUND);
		shader.set_uniform_3fv('u_direct_color', DEFAULT_DIRECT);
	}
}

/**
 * @param {ShaderProgram} shader
 * @param {Float32Array} [camera_pos]
 * @param {object} [fog] fog_uniforms of FogDataProvider, or nothing if it is disabled
 */
function set_fog_uniforms(shader, camera_pos, fog) {
	shader.set_uniform_3fv('u_camera_pos', camera_pos ?? DEFAULT_CAMERA_POS);
	if (fog) {
		shader.set_uniform_1f('u_fog_enabled', fog.enabled);
		shader.set_uniform_4fv('u_fog_density_params', fog.density_params);
		shader.set_uniform_4fv('u_fog_height_plane', fog.height_plane);
		shader.set_uniform_4fv('u_fog_color_height_rate', fog.color_height_rate);
		shader.set_uniform_4fv('u_fog_hdensity_end_color', fog.hdensity_end_color);
		shader.set_uniform_4fv('u_fog_sun_angle_color', fog.sun_angle_color);
		shader.set_uniform_4fv('u_fog_hcolor_end_dist', fog.hcolor_end_dist);
		shader.set_uniform_4fv('u_fog_sun_pct_str', fog.sun_pct_str);
		shader.set_uniform_4fv('u_fog_sun_dir_z_scalar', fog.sun_dir_z_scalar);
		shader.set_uniform_4fv('u_fog_height_coeff', fog.height_coeff);
		shader.set_uniform_4fv('u_fog_main_coeff', fog.main_coeff);
		shader.set_uniform_4fv('u_fog_hdensity_coeff', fog.hdensity_coeff);
		shader.set_uniform_4fv('u_fog_distances', fog.distances);
		shader.set_uniform_4fv('u_fog_hend_color_offset', fog.hend_color_offset);
	} else {
		shader.set_uniform_1f('u_fog_enabled', 0.0);
	}
}

/**
 * @param {ShaderProgram} shader
 * @param {{ camera_pos: Float32Array, lighting_enabled: boolean, light_uniforms: object, fog_uniforms: object }} [params]
 */
function set_scene_uniforms(shader, params) {
	set_light_uniforms(shader, params);
	set_fog_uniforms(shader, params?.camera_pos, params?.fog_uniforms);
}

module.exports = { set_light_uniforms, set_fog_uniforms, set_scene_uniforms };
