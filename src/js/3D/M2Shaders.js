/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

const GLContext = require('./gl/GLContext');

// What m2.*.shader and mpv_m2.*.shader have in common.

// must match MAX_BONES in the vertex shaders
const MAX_BONES = 256;

// below this, surfaces with an alpha key are not drawn
const ALPHA_TEST_VALUE = 0.501960814;

// vertex shader name to ID mapping (matches vertex shader switch cases)
const VERTEX_SHADER_IDS = {
	'Diffuse_T1': 0,
	'Diffuse_Env': 1,
	'Diffuse_T1_T2': 2,
	'Diffuse_T1_Env': 3,
	'Diffuse_Env_T1': 4,
	'Diffuse_Env_Env': 5,
	'Diffuse_T1_Env_T1': 6,
	'Diffuse_T1_T1': 7,
	'Diffuse_T1_T1_T1': 8,
	'Diffuse_EdgeFade_T1': 9,
	'Diffuse_T2': 10,
	'Diffuse_T1_Env_T2': 11,
	'Diffuse_EdgeFade_T1_T2': 12,
	'Diffuse_EdgeFade_Env': 13,
	'Diffuse_T1_T2_T1': 14,
	'Diffuse_T1_T2_T3': 15,
	'Color_T1_T2_T3': 16,
	'BW_Diffuse_T1': 17,
	'BW_Diffuse_T1_T2': 18
};

const PIXEL_SHADER_IDS = {
	'Combiners_Opaque': 0,
	'Combiners_Mod': 1,
	'Combiners_Opaque_Mod': 2,
	'Combiners_Opaque_Mod2x': 3,
	'Combiners_Opaque_Mod2xNA': 4,
	'Combiners_Opaque_Opaque': 5,
	'Combiners_Mod_Mod': 6,
	'Combiners_Mod_Mod2x': 7,
	'Combiners_Mod_Add': 8,
	'Combiners_Mod_Mod2xNA': 9,
	'Combiners_Mod_AddNA': 10,
	'Combiners_Mod_Opaque': 11,
	'Combiners_Opaque_Mod2xNA_Alpha': 12,
	'Combiners_Opaque_AddAlpha': 13,
	'Combiners_Opaque_AddAlpha_Alpha': 14,
	'Combiners_Opaque_Mod2xNA_Alpha_Add': 15,
	'Combiners_Mod_AddAlpha': 16,
	'Combiners_Mod_AddAlpha_Alpha': 17,
	'Combiners_Opaque_Alpha_Alpha': 18,
	'Combiners_Opaque_Mod2xNA_Alpha_3s': 19,
	'Combiners_Opaque_AddAlpha_Wgt': 20,
	'Combiners_Mod_Add_Alpha': 21,
	'Combiners_Opaque_ModNA_Alpha': 22,
	'Combiners_Mod_AddAlpha_Wgt': 23,
	'Combiners_Opaque_Mod_Add_Wgt': 24,
	'Combiners_Opaque_Mod2xNA_Alpha_UnshAlpha': 25,
	'Combiners_Mod_Dual_Crossfade': 26,
	'Combiners_Opaque_Mod2xNA_Alpha_Alpha': 27,
	'Combiners_Mod_Masked_Dual_Crossfade': 28,
	'Combiners_Opaque_Alpha': 29,
	'Guild': 30,
	'Guild_NoBorder': 31,
	'Guild_Opaque': 32,
	'Combiners_Mod_Depth': 33,
	'Illum': 34,
	'Combiners_Mod_Mod_Mod_Const': 35,
	'Combiners_Mod_Mod_Depth': 36
};

// index of the texture that pixel shaders only use as shine, which is added after lighting
const SHINE_TEXTURES = {
	[PIXEL_SHADER_IDS.Combiners_Mod_Add]: 1,
	[PIXEL_SHADER_IDS.Combiners_Mod_AddNA]: 1,
	[PIXEL_SHADER_IDS.Combiners_Opaque_AddAlpha]: 1,
	[PIXEL_SHADER_IDS.Combiners_Opaque_AddAlpha_Alpha]: 1,
	[PIXEL_SHADER_IDS.Combiners_Opaque_Mod2xNA_Alpha_Add]: 2,
	[PIXEL_SHADER_IDS.Combiners_Mod_AddAlpha]: 1,
	[PIXEL_SHADER_IDS.Combiners_Mod_AddAlpha_Alpha]: 1,
	[PIXEL_SHADER_IDS.Combiners_Opaque_AddAlpha_Wgt]: 1,
	[PIXEL_SHADER_IDS.Combiners_Mod_Add_Alpha]: 1,
	[PIXEL_SHADER_IDS.Combiners_Mod_AddAlpha_Wgt]: 1,
	[PIXEL_SHADER_IDS.Combiners_Opaque_Mod2xNA_Alpha_UnshAlpha]: 2
};

// blend modes of materials to those of GLContext
const M2BLEND_TO_EGX = [
	GLContext.BlendMode.OPAQUE,
	GLContext.BlendMode.ALPHA_KEY,
	GLContext.BlendMode.ALPHA,
	GLContext.BlendMode.NO_ALPHA_ADD,
	GLContext.BlendMode.ADD,
	GLContext.BlendMode.MOD,
	GLContext.BlendMode.MOD2X,
	GLContext.BlendMode.BLEND_ADD
];

module.exports = { MAX_BONES, ALPHA_TEST_VALUE, VERTEX_SHADER_IDS, PIXEL_SHADER_IDS, SHINE_TEXTURES, M2BLEND_TO_EGX };
