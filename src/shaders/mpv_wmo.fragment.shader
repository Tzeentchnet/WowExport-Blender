#version 300 es
// Part of wow.export (https://github.com/Kruithne/wow.export), License: MIT
// Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
// Changes copyright (c) 2026 Tzeentchnet
precision highp float;
precision highp int;

// inputs from vertex shader
in vec3 v_normal;
in vec3 v_position;
in vec4 v_color;

// material parameters
uniform int u_pixel_shader;
uniform int u_apply_lighting;

uniform vec3 u_camera_pos;

out vec4 frag_color;

#include "wmo_material.inc.glsl"
#include "mpv_light.inc.glsl"
#include "mpv_fog.inc.glsl"

void main() {
	// windows with water (-1) are drawn like MapObjDiffuse here
	WMOMaterial material = calc_wmo_material(max(u_pixel_shader, 0));

	// lighting: MOCV (v_color.rgb) is precomputed light added to ambient for lit batches
	vec3 lit;
	if (u_apply_lighting != 0)
		lit = calc_exterior_light(material.diffuse, normalize(v_normal), v_color.rgb);
	else
		lit = material.diffuse;

	lit += material.emissive;
	lit = apply_fog(lit, v_position, u_camera_pos);

	frag_color = vec4(lit, material.opacity);
}
