#version 300 es
// Part of wow.export (https://github.com/Kruithne/wow.export), License: MIT
// Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
// Changes copyright (c) 2026 Tzeentchnet
precision highp float;
precision highp int;

// vertex attributes
layout(location = 0) in vec3 a_position;
layout(location = 1) in vec3 a_normal;
layout(location = 4) in vec2 a_texcoord;
layout(location = 5) in vec2 a_texcoord2;
layout(location = 6) in vec4 a_color;
layout(location = 7) in vec4 a_color2;
layout(location = 8) in vec2 a_texcoord3;
layout(location = 9) in vec2 a_texcoord4;
layout(location = 10) in vec4 a_color3;

// uniforms
uniform mat4 u_model;
uniform mat4 u_view;
uniform mat4 u_projection;
uniform int u_vertex_shader;

// outputs
out vec3 v_normal;
out vec3 v_position;
out vec4 v_color;
out vec4 v_color2;
out vec4 v_color3;

#include "wmo_texcoords.inc.glsl"

void main() {
	vec4 world_pos = u_model * vec4(a_position, 1.0);
	gl_Position = u_projection * u_view * world_pos;

	v_normal = normalize(mat3(u_model) * a_normal);
	v_position = world_pos.xyz;
	v_color = a_color;
	v_color2 = a_color2;
	v_color3 = a_color3;

	// windows with water (-1) are drawn like MapObjDiffuse here
	set_wmo_texcoords(max(u_vertex_shader, 0));
}
