// WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
// Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
// Copyright (c) 2026 Tzeentchnet
// License: MIT

// Texture coordinates of M2 models, for previews and the map viewer.
// Needs the attributes a_texcoord and a_texcoord2.

uniform int u_vertex_shader;

// movement of textures
uniform mat4 u_tex_matrix1;
uniform mat4 u_tex_matrix2;

out vec2 v_texcoord;
out vec2 v_texcoord2;
out vec2 v_texcoord3;
out float v_edge_fade;

// calculate environment map coords from view position and normal
vec2 calc_env_coord(vec3 pos_view, vec3 normal_view) {
	vec3 r = reflect(normalize(pos_view), normalize(normal_view));
	float m = 2.0 * sqrt(r.x * r.x + r.y * r.y + (r.z + 1.0) * (r.z + 1.0));
	// textures start at the top, which is where the sky is
	return vec2(r.x / m + 0.5, 0.5 - r.y / m);
}

// edge fade calculation
float calc_edge_fade(vec3 pos_view, vec3 normal_view) {
	vec3 view_dir = normalize(-pos_view);
	float n_dot_v = abs(dot(normalize(normal_view), view_dir));
	return clamp(n_dot_v * n_dot_v, 0.0, 1.0);
}

void set_m2_texcoords(vec3 pos_view, vec3 normal_view) {
	vec2 uv1 = (u_tex_matrix1 * vec4(a_texcoord, 0.0, 1.0)).xy;
	vec2 uv2 = (u_tex_matrix2 * vec4(a_texcoord2, 0.0, 1.0)).xy;
	vec2 env_coord = calc_env_coord(pos_view, normal_view);
	float edge_scan = calc_edge_fade(pos_view, normal_view);
	v_edge_fade = 1.0;

	v_texcoord = a_texcoord;
	v_texcoord2 = vec2(0.0);
	v_texcoord3 = vec2(0.0);

	switch (u_vertex_shader) {
		case 0: // Diffuse_T1
			v_texcoord = uv1;
			break;

		case 1: // Diffuse_Env
			v_texcoord = env_coord;
			break;

		case 2: // Diffuse_T1_T2
			v_texcoord = uv1;
			v_texcoord2 = uv2;
			break;

		case 3: // Diffuse_T1_Env
			v_texcoord = uv1;
			v_texcoord2 = env_coord;
			break;

		case 4: // Diffuse_Env_T1
			v_texcoord = env_coord;
			v_texcoord2 = uv1;
			break;

		case 5: // Diffuse_Env_Env
			v_texcoord = env_coord;
			v_texcoord2 = env_coord;
			break;

		case 6: // Diffuse_T1_Env_T1
			v_texcoord = uv1;
			v_texcoord2 = env_coord;
			v_texcoord3 = uv1;
			break;

		case 7: // Diffuse_T1_T1
			v_texcoord = uv1;
			v_texcoord2 = uv1;
			break;

		case 8: // Diffuse_T1_T1_T1
			v_texcoord = uv1;
			v_texcoord2 = uv1;
			v_texcoord3 = uv1;
			break;

		case 9: // Diffuse_EdgeFade_T1
			v_edge_fade = edge_scan;
			v_texcoord = uv1;
			break;

		case 10: // Diffuse_T2
			v_texcoord = uv2;
			break;

		case 11: // Diffuse_T1_Env_T2
			v_texcoord = uv1;
			v_texcoord2 = env_coord;
			v_texcoord3 = uv2;
			break;

		case 12: // Diffuse_EdgeFade_T1_T2
			v_edge_fade = edge_scan;
			v_texcoord = uv1;
			v_texcoord2 = uv2;
			break;

		case 13: // Diffuse_EdgeFade_Env
			v_edge_fade = edge_scan;
			v_texcoord = env_coord;
			break;

		case 14: // Diffuse_T1_T2_T1
			v_texcoord = uv1;
			v_texcoord2 = uv2;
			v_texcoord3 = uv1;
			break;

		case 15: // Diffuse_T1_T2_T3
			v_texcoord = uv1;
			v_texcoord2 = uv2;
			v_texcoord3 = a_texcoord2;
			break;

		case 16: // Color_T1_T2_T3
			v_texcoord = uv2;
			v_texcoord2 = vec2(0.0);
			v_texcoord3 = a_texcoord2;
			break;

		case 17: // BW_Diffuse_T1
		case 18: // BW_Diffuse_T1_T2
			v_texcoord = uv1;
			break;

		default:
			v_texcoord = a_texcoord;
			break;
	}
}
