#version 300 es
// Part of wow.export (https://github.com/Kruithne/wow.export), License: MIT
// Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
// Changes copyright (c) 2026 Tzeentchnet
precision highp float;
precision highp int;

// vertex attributes
layout(location = 0) in vec3 a_position;
layout(location = 1) in vec3 a_normal;
layout(location = 2) in uvec4 a_bone_indices;
layout(location = 3) in vec4 a_bone_weights;
layout(location = 4) in vec2 a_texcoord;
layout(location = 5) in vec2 a_texcoord2;

// uniforms
uniform mat4 u_view_matrix;
uniform mat4 u_projection_matrix;
uniform mat4 u_model_matrix;
uniform vec3 u_view_up;
uniform float u_time;

// bone matrices (max 256 bones)
uniform int u_bone_count;
#define MAX_BONES 256
uniform VsBoneUbo {
	mat4 u_bone_matrices[MAX_BONES];
};
// texture transform matrices
uniform mat4 u_tex_matrix1;
uniform mat4 u_tex_matrix2;

// outputs
out vec3 v_normal;
out vec3 v_position_view;

#include "m2_texcoords.inc.glsl"

void main() {
	// bone skinning
	mat4 bone_transform = mat4(1.0);

	// note: legacy m2 bone skinning disabled until animation system is fixed
	if (u_bone_count > 0) {
		float total_weight = dot(a_bone_weights, vec4(1.0));
		if (total_weight > 0.0) {
			bone_transform = mat4(0.0);
			bone_transform += a_bone_weights.x * u_bone_matrices[a_bone_indices.x];
			bone_transform += a_bone_weights.y * u_bone_matrices[a_bone_indices.y];
			bone_transform += a_bone_weights.z * u_bone_matrices[a_bone_indices.z];
			bone_transform += a_bone_weights.w * u_bone_matrices[a_bone_indices.w];
		}
	}

	// transform position
	vec4 skinned_pos = bone_transform * vec4(a_position, 1.0);
	vec4 world_pos = u_model_matrix * skinned_pos;
	vec4 view_pos = u_view_matrix * world_pos;

	gl_Position = u_projection_matrix * view_pos;

	// transform normal
	mat3 normal_matrix = transpose(inverse(mat3(u_view_matrix * u_model_matrix * bone_transform)));
	vec3 normal_view = normalize(normal_matrix * a_normal);

	v_normal = normal_view;
	v_position_view = view_pos.xyz;

	vec2 uv1 = (u_tex_matrix1 * vec4(a_texcoord, 0.0, 1.0)).xy;
	vec2 uv2 = (u_tex_matrix2 * vec4(a_texcoord2, 0.0, 1.0)).xy;
	set_m2_texcoords(uv1, uv2, view_pos.xyz, normal_view);
}
