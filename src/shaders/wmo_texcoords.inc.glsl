// WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
// Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
// Copyright (c) 2026 Tzeentchnet
// License: MIT

// Texture coordinates of WMOs, for previews and the map viewer.
// Needs the attributes a_position, a_normal and a_texcoord to a_texcoord4.

out vec2 v_texcoord;
out vec2 v_texcoord2;
out vec2 v_texcoord3;
out vec2 v_texcoord4;

void set_wmo_texcoords(int vertex_shader) {
	v_texcoord4 = a_texcoord4;

	// un-swizzle from WebGL (X, Z, -Y) back to WoW (X, Y, Z) for UV computations
	vec3 wow_normal = vec3(a_normal.x, -a_normal.z, a_normal.y);

	// WMO vertex shader modes
	switch (vertex_shader) {
		case 0: // MapObjDiffuse_T1
			v_texcoord = a_texcoord;
			v_texcoord2 = a_texcoord2;
			v_texcoord3 = a_texcoord3;
			break;
		case 1: // MapObjDiffuse_T1_Refl
			v_texcoord = a_texcoord;
			v_texcoord2 = reflect(normalize(vec3(1.0)), wow_normal).xy; // TODO: 1.0 => cameraPoint
			v_texcoord3 = a_texcoord3;
			break;
		case 2: // MapObjDiffuse_T1_Env_T2
			v_texcoord = a_texcoord;
			v_texcoord2 = a_texcoord2;
			v_texcoord3 = a_texcoord3;
			break;
		case 3: // MapObjSpecular_T1
			v_texcoord = a_texcoord;
			v_texcoord2 = a_texcoord2; // not used
			v_texcoord3 = a_texcoord3; // not used
			break;
		case 4: // MapObjDiffuse_Comp
			v_texcoord = a_texcoord;
			v_texcoord2 = a_texcoord2;
			v_texcoord3 = a_texcoord3; // not used
			break;
		case 5: // MapObjDiffuse_Comp_Refl
			v_texcoord = a_texcoord;
			v_texcoord2 = a_texcoord2;
			v_texcoord3 = reflect(normalize(vec3(1.0)), wow_normal).xy; // TODO: 1.0 => cameraPoint
			break;
		case 6: // MapObjDiffuse_Comp_Terrain
			v_texcoord = a_texcoord;
			v_texcoord2 = vec2(a_position.x, -a_position.z) * -0.239999995;
			v_texcoord3 = a_texcoord3; // not used
			break;
		case 7: // MapObjDiffuse_CompAlpha
			v_texcoord = a_texcoord;
			v_texcoord2 = vec2(a_position.x, -a_position.z) * -0.239999995;
			v_texcoord3 = a_texcoord3; // not used
			break;
		case 8: // MapObjParallax
			v_texcoord = a_texcoord;
			v_texcoord2 = a_texcoord2;
			v_texcoord3 = a_texcoord3;
			break;
		default: // waterWindow / submarineWindow (-1)
			v_texcoord = vec2(0.0, 1.0);
			v_texcoord2 = vec2(0.0, 1.0);
			v_texcoord3 = vec2(0.0, 1.0);
			break;
	}
}
