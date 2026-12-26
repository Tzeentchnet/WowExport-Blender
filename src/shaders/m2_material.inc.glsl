// WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
// Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
// Copyright (c) 2026 Tzeentchnet
// License: MIT

// Materials of M2 models before lighting, for previews and the map viewer.

in vec2 v_texcoord;
in vec2 v_texcoord2;
in vec2 v_texcoord3;
in float v_edge_fade;

uniform sampler2D u_texture1;
uniform sampler2D u_texture2;
uniform sampler2D u_texture3;
uniform sampler2D u_texture4;

uniform int u_pixel_shader;
uniform int u_blend_mode;
uniform vec4 u_mesh_color;   // vertex color + alpha
uniform vec3 u_tex_sample_alpha;  // texture weight values
uniform float u_alpha_test;  // alpha test threshold (0.502 for mode 1)

struct M2Material {
	vec3 diffuse;
	vec3 specular;
	float opacity;
};

M2Material calc_m2_material() {
	// how strong the glow of each texture is, or how much of the second and third texture is
	// visible with the shaders that fade between them
	vec3 tex_weights = u_tex_sample_alpha;
	vec2 crossfade = clamp(tex_weights.gb, 0.0, 1.0);

	// use correct UV coordinates based on shader mode
	vec2 uv1 = v_texcoord;
	vec2 uv2 = v_texcoord2;
	vec2 uv3 = v_texcoord3;

	// special case: shaders 26, 27, 28 use uv1 for all texture samples
	if (u_pixel_shader == 26 || u_pixel_shader == 27 || u_pixel_shader == 28) {
		uv2 = uv1;
		uv3 = uv1;
	}

	vec4 tex1 = texture(u_texture1, uv1);
	vec4 tex2 = texture(u_texture2, uv2);
	vec4 tex3 = texture(u_texture3, uv3);
	vec4 tex4 = texture(u_texture4, v_texcoord2);

	vec3 mesh_color = u_mesh_color.rgb;
	float mesh_opacity = u_mesh_color.a * v_edge_fade;

	M2Material material = M2Material(vec3(0.0), vec3(0.0), 0.0);
	float discard_alpha = 1.0;
	bool can_discard = false;

	// Blizzard M2 combiner shaders, reference: https://wowdev.wiki/M2#Shaders
	switch (u_pixel_shader) {
		case 0: // Combiners_Opaque
			material.diffuse = mesh_color * tex1.rgb;
			break;

		case 1: // Combiners_Mod
			material.diffuse = mesh_color * tex1.rgb;
			discard_alpha = tex1.a;
			can_discard = true;
			break;

		case 2: // Combiners_Opaque_Mod
			material.diffuse = mesh_color * tex1.rgb * tex2.rgb;
			discard_alpha = tex2.a;
			can_discard = true;
			break;

		case 3: // Combiners_Opaque_Mod2x
			material.diffuse = mesh_color * tex1.rgb * tex2.rgb * 2.0;
			discard_alpha = tex2.a * 2.0;
			can_discard = true;
			break;

		case 4: // Combiners_Opaque_Mod2xNA
			material.diffuse = mesh_color * tex1.rgb * tex2.rgb * 2.0;
			break;

		case 5: // Combiners_Opaque_Opaque
			material.diffuse = mesh_color * tex1.rgb * tex2.rgb;
			break;

		case 6: // Combiners_Mod_Mod
			material.diffuse = mesh_color * tex1.rgb * tex2.rgb;
			discard_alpha = tex1.a * tex2.a;
			can_discard = true;
			break;

		case 7: // Combiners_Mod_Mod2x
			material.diffuse = mesh_color * tex1.rgb * tex2.rgb * 2.0;
			discard_alpha = tex1.a * tex2.a * 2.0;
			can_discard = true;
			break;

		case 8: // Combiners_Mod_Add
			material.diffuse = mesh_color * tex1.rgb;
			discard_alpha = tex1.a + tex2.a;
			can_discard = true;
			material.specular = tex2.rgb;
			break;

		case 9: // Combiners_Mod_Mod2xNA
			material.diffuse = mesh_color * tex1.rgb * tex2.rgb * 2.0;
			discard_alpha = tex1.a;
			can_discard = true;
			break;

		case 10: // Combiners_Mod_AddNA
			material.diffuse = mesh_color * tex1.rgb;
			discard_alpha = tex1.a;
			can_discard = true;
			material.specular = tex2.rgb;
			break;

		case 11: // Combiners_Mod_Opaque
			material.diffuse = mesh_color * tex1.rgb * tex2.rgb;
			discard_alpha = tex1.a;
			can_discard = true;
			break;

		case 12: // Combiners_Opaque_Mod2xNA_Alpha
			material.diffuse = mesh_color * mix(tex1.rgb * tex2.rgb * 2.0, tex1.rgb, vec3(tex1.a));
			break;

		case 13: // Combiners_Opaque_AddAlpha
			material.diffuse = mesh_color * tex1.rgb;
			material.specular = tex2.rgb * tex2.a;
			break;

		case 14: // Combiners_Opaque_AddAlpha_Alpha
			material.diffuse = mesh_color * tex1.rgb;
			material.specular = tex2.rgb * tex2.a * (1.0 - tex1.a);
			break;

		case 15: // Combiners_Opaque_Mod2xNA_Alpha_Add
			material.diffuse = mesh_color * mix(tex1.rgb * tex2.rgb * 2.0, tex1.rgb, vec3(tex1.a));
			material.specular = tex3.rgb * tex3.a * tex_weights.b;
			break;

		case 16: // Combiners_Mod_AddAlpha
			material.diffuse = mesh_color * tex1.rgb;
			discard_alpha = tex1.a;
			can_discard = true;
			material.specular = tex2.rgb * tex2.a;
			break;

		case 17: // Combiners_Mod_AddAlpha_Alpha
			material.diffuse = mesh_color * tex1.rgb;
			discard_alpha = tex1.a + tex2.a * (0.3 * tex2.r + 0.59 * tex2.g + 0.11 * tex2.b);
			can_discard = true;
			material.specular = tex2.rgb * tex2.a * (1.0 - tex1.a);
			break;

		case 18: // Combiners_Opaque_Alpha_Alpha
			material.diffuse = mesh_color * mix(mix(tex1.rgb, tex2.rgb, vec3(tex2.a)), tex1.rgb, vec3(tex1.a));
			break;

		case 19: // Combiners_Opaque_Mod2xNA_Alpha_3s
			material.diffuse = mesh_color * mix(tex1.rgb * tex2.rgb * 2.0, tex3.rgb, vec3(tex3.a));
			break;

		case 20: // Combiners_Opaque_AddAlpha_Wgt
			material.diffuse = mesh_color * tex1.rgb;
			material.specular = tex2.rgb * tex2.a * tex_weights.g;
			break;

		case 21: // Combiners_Mod_Add_Alpha
			material.diffuse = mesh_color * tex1.rgb;
			discard_alpha = tex1.a + tex2.a;
			can_discard = true;
			material.specular = tex2.rgb * (1.0 - tex1.a);
			break;

		case 22: // Combiners_Opaque_ModNA_Alpha
			material.diffuse = mesh_color * mix(tex1.rgb * tex2.rgb, tex1.rgb, vec3(tex1.a));
			break;

		case 23: // Combiners_Mod_AddAlpha_Wgt
			material.diffuse = mesh_color * tex1.rgb;
			discard_alpha = tex1.a;
			can_discard = true;
			material.specular = tex2.rgb * tex2.a * tex_weights.g;
			break;

		case 24: // Combiners_Opaque_Mod_Add_Wgt
			material.diffuse = mesh_color * mix(tex1.rgb, tex2.rgb, vec3(tex2.a));
			material.specular = tex1.rgb * tex1.a * tex_weights.r;
			break;

		case 25: // Combiners_Opaque_Mod2xNA_Alpha_UnshAlpha
			{
				float glow_opacity = clamp(tex3.a * tex_weights.b, 0.0, 1.0);
				material.diffuse = mesh_color * mix(tex1.rgb * tex2.rgb * 2.0, tex1.rgb, vec3(tex1.a)) * (1.0 - glow_opacity);
				material.specular = tex3.rgb * glow_opacity;
			}
			break;

		case 26: // Combiners_Mod_Dual_Crossfade
			{
				vec4 mixed = mix(mix(tex1, tex2, vec4(crossfade.x)), tex3, vec4(crossfade.y));
				material.diffuse = mesh_color * mixed.rgb;
				discard_alpha = mixed.a;
				can_discard = true;
			}
			break;

		case 27: // Combiners_Opaque_Mod2xNA_Alpha_Alpha
			material.diffuse = mesh_color * mix(mix(tex1.rgb * tex2.rgb * 2.0, tex3.rgb, vec3(tex3.a)), tex1.rgb, vec3(tex1.a));
			break;

		case 28: // Combiners_Mod_Masked_Dual_Crossfade
			{
				vec4 mixed = mix(mix(tex1, tex2, vec4(crossfade.x)), tex3, vec4(crossfade.y));
				material.diffuse = mesh_color * mixed.rgb;
				discard_alpha = mixed.a * tex4.a;
				can_discard = true;
			}
			break;

		case 29: // Combiners_Opaque_Alpha
			material.diffuse = mesh_color * mix(tex1.rgb, tex2.rgb, vec3(tex2.a));
			break;

		case 30: // Guild
			material.diffuse = mesh_color * mix(tex1.rgb * mix(vec3(1.0), tex2.rgb, vec3(tex2.a)), tex3.rgb, vec3(tex3.a));
			discard_alpha = tex1.a;
			can_discard = true;
			break;

		case 31: // Guild_NoBorder
			material.diffuse = mesh_color * tex1.rgb * mix(vec3(1.0), tex2.rgb, vec3(tex2.a));
			discard_alpha = tex1.a;
			can_discard = true;
			break;

		case 32: // Guild_Opaque
			material.diffuse = mesh_color * mix(tex1.rgb * mix(vec3(1.0), tex2.rgb, vec3(tex2.a)), tex3.rgb, vec3(tex3.a));
			break;

		case 33: // Combiners_Mod_Depth
			material.diffuse = mesh_color * tex1.rgb;
			discard_alpha = tex1.a;
			can_discard = true;
			break;

		case 34: // Illum
			discard_alpha = tex1.a;
			can_discard = true;
			break;

		case 35: // Combiners_Mod_Mod_Mod_Const
			{
				vec4 combined = tex1 * tex2 * tex3;
				material.diffuse = mesh_color * combined.rgb;
				discard_alpha = combined.a;
				can_discard = true;
			}
			break;

		case 36: // Combiners_Mod_Mod_Depth
			material.diffuse = mesh_color * tex1.rgb * tex2.rgb;
			discard_alpha = tex1.a * tex2.a;
			can_discard = true;
			break;

		default:
			material.diffuse = mesh_color * tex1.rgb;
			break;
	}

	// calculate final opacity based on blend mode
	bool do_discard = false;

	if (u_blend_mode == 13) {
		// constant alpha blend
		material.opacity = discard_alpha * mesh_opacity;
	} else if (u_blend_mode == 1) {
		// alpha key - hard cutoff
		material.opacity = mesh_opacity;
		if (can_discard && discard_alpha < u_alpha_test)
			do_discard = true;
	} else if (u_blend_mode == 0) {
		// opaque
		material.opacity = mesh_opacity;
	} else if (u_blend_mode == 4 || u_blend_mode == 5) {
		// MOD and MOD2X blend modes: discard low alpha pixels to prevent holdout
		// these modes multiply destination by source, so low alpha = black = destroys destination
		material.opacity = discard_alpha * mesh_opacity;
		if (can_discard && discard_alpha < u_alpha_test)
			do_discard = true;
	} else {
		// other blend modes
		material.opacity = discard_alpha * mesh_opacity;
	}

	if (do_discard)
		discard;

	return material;
}
