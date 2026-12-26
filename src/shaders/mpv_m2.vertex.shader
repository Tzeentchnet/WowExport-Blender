#version 300 es
// Part of wow.export (https://github.com/Kruithne/wow.export), License: MIT
// Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
// Changes copyright (c) 2026 Tzeentchnet
precision highp float;
precision highp int;

layout(location = 0) in vec3 a_position;
layout(location = 1) in vec3 a_normal;
layout(location = 2) in uvec4 a_bone_indices;
layout(location = 3) in vec4 a_bone_weights;
layout(location = 4) in vec2 a_texcoord;
layout(location = 5) in vec2 a_texcoord2;

// per-instance model matrix (4 columns)
layout(location = 6) in vec4 a_model_col0;
layout(location = 7) in vec4 a_model_col1;
layout(location = 8) in vec4 a_model_col2;
layout(location = 9) in vec4 a_model_col3;

uniform mat4 u_view;
uniform mat4 u_projection;

// bone skinning
#define MAX_BONES 256
uniform int u_bone_count;
layout(std140) uniform BoneMatrices {
	mat4 u_bone_matrices[MAX_BONES];
};

out vec3 v_normal;
out vec3 v_position;

#include "m2_texcoords.inc.glsl"

void main() {
	// bone skinning
	vec4 skinned_pos;
	vec3 skinned_normal;

	if (u_bone_count > 0) {
		float total_weight = dot(a_bone_weights, vec4(1.0));
		if (total_weight > 0.0) {
			mat4 bone_transform = mat4(0.0);
			bone_transform += a_bone_weights.x * u_bone_matrices[a_bone_indices.x];
			bone_transform += a_bone_weights.y * u_bone_matrices[a_bone_indices.y];
			bone_transform += a_bone_weights.z * u_bone_matrices[a_bone_indices.z];
			bone_transform += a_bone_weights.w * u_bone_matrices[a_bone_indices.w];
			skinned_pos = bone_transform * vec4(a_position, 1.0);
			skinned_normal = mat3(bone_transform) * a_normal;
		} else {
			skinned_pos = vec4(a_position, 1.0);
			skinned_normal = a_normal;
		}
	} else {
		skinned_pos = vec4(a_position, 1.0);
		skinned_normal = a_normal;
	}

	mat4 model = mat4(a_model_col0, a_model_col1, a_model_col2, a_model_col3);
	vec4 world_pos = model * skinned_pos;
	vec4 view_pos = u_view * world_pos;
	gl_Position = u_projection * view_pos;

	// world-space normal for fragment lighting
	v_normal = normalize(mat3(model) * skinned_normal);
	v_position = world_pos.xyz;

	// view-space for env map / edge fade
	vec3 normal_view = normalize(mat3(u_view) * v_normal);
	set_m2_texcoords(a_texcoord, a_texcoord2, view_pos.xyz, normal_view);
}
