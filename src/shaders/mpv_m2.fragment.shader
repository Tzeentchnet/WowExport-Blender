#version 300 es
// Part of wow.export (https://github.com/Kruithne/wow.export), License: MIT
// Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
// Changes copyright (c) 2026 Tzeentchnet
precision highp float;
precision highp int;

in vec3 v_normal;
in vec3 v_position;

uniform int u_apply_lighting;

uniform vec3 u_camera_pos;

out vec4 frag_color;

#include "m2_material.inc.glsl"
#include "mpv_light.inc.glsl"
#include "mpv_fog.inc.glsl"

vec3 calc_lighting(vec3 color) {
	if (u_apply_lighting == 0)
		return color;

	return calc_exterior_light(color, normalize(v_normal));
}

void main() {
	M2Material material = calc_m2_material();

	vec3 lit_color = calc_lighting(material.diffuse) + material.specular;
	lit_color = apply_fog(lit_color, v_position, u_camera_pos);

	frag_color = vec4(lit_color, material.opacity);
}
