#version 300 es
// Part of wow.export (https://github.com/Kruithne/wow.export), License: MIT
// Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
// Changes copyright (c) 2026 Tzeentchnet
precision highp float;
precision highp int;

// inputs from vertex shader
in vec3 v_normal;
in vec3 v_position_view;

uniform vec3 u_tex_sample_alpha;  // texture weight values

// lighting (simplified for preview)
uniform vec3 u_ambient_color;
uniform vec3 u_diffuse_color;
uniform vec3 u_light_dir;
uniform int u_apply_lighting;

// wireframe mode
uniform int u_wireframe;
uniform vec4 u_wireframe_color;

// output
out vec4 frag_color;

#include "m2_material.inc.glsl"

// calculate diffuse lighting
vec3 calc_lighting(vec3 color, vec3 normal) {
	if (u_apply_lighting == 0)
		return color;

	vec3 n = normalize(normal);
	float n_dot_l = max(dot(n, normalize(-u_light_dir)), 0.0);

	vec3 ambient = u_ambient_color * color;
	vec3 diffuse = u_diffuse_color * color * n_dot_l;

	return ambient + diffuse;
}

void main() {
	if (u_wireframe != 0) {
		frag_color = u_wireframe_color;
		return;
	}

	M2Material material = calc_m2_material(u_tex_sample_alpha, clamp(u_tex_sample_alpha.gb, 0.0, 1.0));

	// apply lighting
	vec3 lit_color = calc_lighting(material.diffuse, v_normal);

	// add specular (disabled for debugging)
	// lit_color += material.specular;

	frag_color = vec4(lit_color, material.opacity);
}
