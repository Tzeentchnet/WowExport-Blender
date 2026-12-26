#version 300 es
// Part of wow.export (https://github.com/Kruithne/wow.export), License: MIT
// Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
// Changes copyright (c) 2026 Tzeentchnet
precision highp float;
precision highp int;

// inputs from vertex shader
in vec3 v_normal;
in vec3 v_position_view;
in vec4 v_color;

// material parameters
uniform int u_pixel_shader;
uniform int u_use_vertex_color;

// lighting
uniform vec3 u_light_dir;
uniform int u_apply_lighting;

// wireframe
uniform int u_wireframe;
uniform vec4 u_wireframe_color;

// output
out vec4 frag_color;

#include "wmo_material.inc.glsl"

// calculate diffuse lighting
vec3 calc_lighting(vec3 color, vec3 normal) {
	if (u_apply_lighting == 0)
		return color;

	vec3 n = normalize(normal);
	float n_dot_l = max(dot(n, normalize(u_light_dir)), 0.0);

	float ambient_strength = 0.3;
	vec3 lighting = vec3(ambient_strength) + vec3(n_dot_l);

	return color * lighting;
}

void main() {
	if (u_wireframe != 0) {
		frag_color = u_wireframe_color;
		return;
	}

	WMOMaterial material = calc_wmo_material(u_pixel_shader);

	// apply vertex color if enabled
	if (u_use_vertex_color != 0)
		material.diffuse *= v_color.rgb;

	// apply lighting
	vec3 lit_color = calc_lighting(material.diffuse, v_normal);

	// add emissive (unaffected by lighting)
	lit_color += material.emissive;

	frag_color = vec4(lit_color, material.opacity);
}
