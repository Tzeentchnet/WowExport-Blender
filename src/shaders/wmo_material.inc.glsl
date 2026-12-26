// WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
// Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
// Copyright (c) 2026 Tzeentchnet
// License: MIT

// Materials of WMOs before lighting, for previews and the map viewer.

in vec2 v_texcoord;
in vec2 v_texcoord2;
in vec2 v_texcoord3;
in vec2 v_texcoord4;
in vec4 v_color2;
in vec4 v_color3;

uniform sampler2D u_texture1;
uniform sampler2D u_texture2;
uniform sampler2D u_texture3;
uniform sampler2D u_texture4;
uniform sampler2D u_texture5;
uniform sampler2D u_texture6;
uniform sampler2D u_texture7;
uniform sampler2D u_texture8;
uniform sampler2D u_texture9;

uniform int u_blend_mode;

struct WMOMaterial {
	vec3 diffuse;
	vec3 emissive;
	float opacity;
};

WMOMaterial calc_wmo_material(int pixel_shader) {
	vec4 tex1 = texture(u_texture1, v_texcoord);
	vec4 tex2 = texture(u_texture2, v_texcoord2);

	WMOMaterial material = WMOMaterial(vec3(0.0), vec3(0.0), 0.0);

	// WMO pixel shader modes
	// https://github.com/Deamon87/WebWowViewerCpp/blob/master/wowViewerLib/shaders/glsl/common/commonWMOMaterial.glsl
	switch (pixel_shader) {
		case -1: // waterWindow / submarineWindow
			material.diffuse = tex1.rgb * tex2.rgb;
			material.opacity = tex1.a;
			break;

		case 0: // MapObjDiffuse
			material.diffuse = tex1.rgb;
			material.opacity = tex1.a;
			break;

		case 1: // MapObjSpecular
			material.diffuse = tex1.rgb;
			material.opacity = tex1.a;
			break;

		case 2: // MapObjMetal
			material.diffuse = tex1.rgb;
			material.opacity = tex1.a;
			break;

		case 3: // MapObjEnv
			material.diffuse = tex1.rgb;
			material.emissive = tex2.rgb * tex1.a;
			material.opacity = 1.0;
			break;

		case 4: // MapObjOpaque
			material.diffuse = tex1.rgb;
			material.opacity = 1.0;
			break;

		case 5: // MapObjEnvMetal
			material.diffuse = tex1.rgb;
			material.emissive = (tex1.rgb * tex1.a) * tex2.rgb;
			material.opacity = 1.0;
			break;

		case 6: { // MapObjTwoLayerDiffuse
			vec3 layer1_6 = tex1.rgb;
			vec3 layer2_6 = mix(layer1_6, tex2.rgb, tex2.a);
			material.diffuse = mix(layer2_6, layer1_6, v_color2.a);
			material.opacity = tex1.a;
			break;
		}

		case 7: { // MapObjTwoLayerEnvMetal
			vec4 tex3_7 = texture(u_texture3, v_texcoord3);
			vec4 color_mix = mix(tex1, tex1, 1.0 - v_color2.a);
			material.diffuse = color_mix.rgb;
			material.emissive = (color_mix.rgb * color_mix.a) * tex3_7.rgb;
			material.opacity = tex1.a;
			break;
		}

		case 8: // MapObjTwoLayerTerrain
			material.diffuse = mix(tex2.rgb, tex1.rgb, v_color2.a);
			material.opacity = tex1.a;
			break;

		case 9: // MapObjDiffuseEmissive
			material.diffuse = tex1.rgb;
			material.emissive = tex2.rgb * tex2.a * v_color2.a;
			material.opacity = tex1.a;
			break;

		case 10: { // MapObjMaskedEnvMetal
			vec4 tex3_10 = texture(u_texture3, v_texcoord3);
			float mix_factor = clamp(tex3_10.a * v_color2.a, 0.0, 1.0);
			material.diffuse = mix(mix((tex1.rgb * tex2.rgb) * 2.0, tex3_10.rgb, mix_factor), tex1.rgb, tex1.a);
			material.opacity = tex1.a;
			break;
		}

		case 11: { // MapObjEnvMetalEmissive
			vec4 tex3_11 = texture(u_texture3, v_texcoord3);
			material.diffuse = tex1.rgb;
			material.emissive = ((tex1.rgb * tex1.a) * tex2.rgb) + ((tex3_11.rgb * tex3_11.a) * v_color2.a);
			material.opacity = tex1.a;
			break;
		}

		case 12: // MapObjTwoLayerDiffuseOpaque
			material.diffuse = mix(tex2.rgb, tex1.rgb, v_color2.a);
			material.opacity = 1.0;
			break;

		case 13: // MapObjTwoLayerDiffuseEmissive
			vec3 t1_diffuse = tex2.rgb * (1.0 - tex2.a);
			material.diffuse = mix(t1_diffuse, tex1.rgb, v_color2.a);
			material.emissive = (tex2.rgb * tex2.a) * (1.0 - v_color2.a);
			material.opacity = tex1.a;
			break;

		case 14: { // MapObjAdditiveMaskedEnvMetal
			vec4 tex3_14 = texture(u_texture3, v_texcoord3);
			material.diffuse = mix(
				(tex1.rgb * tex2.rgb * 2.0) + (tex3_14.rgb * clamp(tex3_14.a * v_color2.a, 0.0, 1.0)),
				tex1.rgb,
				tex1.a
			);
			material.opacity = 1.0;
			break;
		}

		case 15: { // MapObjTwoLayerDiffuseMod2x
			vec4 tex3_15 = texture(u_texture3, v_texcoord3);
			vec3 layer1_15 = tex1.rgb;
			vec3 layer2_15 = mix(layer1_15, tex2.rgb, tex2.a);
			vec3 layer3_15 = mix(layer2_15, layer1_15, v_color2.a);
			material.diffuse = layer3_15 * tex3_15.rgb * 2.0;
			material.opacity = tex1.a;
			break;
		}

		case 16: // MapObjTwoLayerDiffuseMod2xNA
			vec3 layer1_16 = (tex1.rgb * tex2.rgb) * 2.0;
			material.diffuse = mix(tex1.rgb, layer1_16, v_color2.a);
			material.opacity = tex1.a;
			break;

		case 17: { // MapObjTwoLayerDiffuseAlpha
			vec4 tex3_17 = texture(u_texture3, v_texcoord3);
			vec3 layer1_17 = tex1.rgb;
			vec3 layer2_17 = mix(layer1_17, tex2.rgb, tex2.a);
			vec3 layer3_17 = mix(layer2_17, layer1_17, tex3_17.a);
			material.diffuse = (layer3_17 * tex3_17.rgb) * 2.0;
			material.opacity = tex1.a;
			break;
		}

		case 18: // MapObjLod
			material.diffuse = tex1.rgb;
			material.opacity = tex1.a;
			break;

		case 19: // MapObjParallax (simplified)
			material.diffuse = tex1.rgb;
			material.opacity = tex1.a;
			break;

		case 20: { // MapObjUnkShader
			vec4 tex2_20 = texture(u_texture2, v_texcoord);
			vec4 tex3_20 = texture(u_texture3, v_texcoord2);
			vec4 tex4_20 = texture(u_texture4, v_texcoord3);
			vec4 tex5_20 = texture(u_texture5, v_texcoord4);
			vec4 tex6_20 = texture(u_texture6, v_texcoord);
			vec4 tex7_20 = texture(u_texture7, v_texcoord2);
			vec4 tex8_20 = texture(u_texture8, v_texcoord3);
			vec4 tex9_20 = texture(u_texture9, v_texcoord4);

			float second_color_sum = dot(v_color3.bgr, vec3(1.0));
			vec4 weights = vec4(v_color3.bgr, 1.0 - clamp(second_color_sum, 0.0, 1.0));
			vec4 heights = max(vec4(tex6_20.a, tex7_20.a, tex8_20.a, tex9_20.a), 0.004);
			vec4 alpha_vec = weights * heights;
			float weights_max = max(alpha_vec.r, max(alpha_vec.g, max(alpha_vec.b, alpha_vec.a)));
			vec4 alpha_vec2 = (1.0 - clamp(vec4(weights_max) - alpha_vec, 0.0, 1.0)) * alpha_vec;
			vec4 alpha_normalized = alpha_vec2 * (1.0 / dot(alpha_vec2, vec4(1.0)));

			vec4 tex_mixed = tex2_20 * alpha_normalized.r +
							tex3_20 * alpha_normalized.g +
							tex4_20 * alpha_normalized.b +
							tex5_20 * alpha_normalized.a;

			vec4 env_tex = vec4(0.0); // env texture would use posToTexCoord - simplified here
			material.emissive = (tex_mixed.a * env_tex.rgb) * tex_mixed.rgb;
			material.diffuse = mix(tex_mixed.rgb, vec3(0.0), v_color3.a);
			material.opacity = tex_mixed.a;
			break;
		}

		default:
			material.diffuse = tex1.rgb;
			material.opacity = tex1.a;
			break;
	}

	// alpha test for blend mode 1 (alpha key)
	if (u_blend_mode == 1 && material.opacity < 0.904)
		discard;

	// blend modes 0/1 are non-blended, force opaque output
	// prevents canvas alpha compositing from causing semi-transparency
	if (u_blend_mode <= 1)
		material.opacity = 1.0;

	return material;
}
