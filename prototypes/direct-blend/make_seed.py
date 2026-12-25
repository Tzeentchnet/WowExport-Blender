# SPDX-FileCopyrightText: 2026 Tzeentchnet
# SPDX-License-Identifier: MIT
"""Saves the file which the prototype copies its structures from. Run it with the oldest supported Blender."""

import bpy, sys, struct
out = sys.argv[sys.argv.index('--') + 1]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.context.preferences.filepaths.save_version = 0
scene = bpy.context.scene
scene.render.fps = 30
if hasattr(scene.render, 'anisotropic_filter'):
    scene.render.anisotropic_filter = 'FILTER_16'
for screen in bpy.data.screens:
    for area in screen.areas:
        if area.type == 'VIEW_3D':
            area.spaces.active.shading.type = 'MATERIAL'

col = bpy.data.collections.new('SeedCollection'); scene.collection.children.link(col)

arm = bpy.data.armatures.new('SeedArmature'); arm.display_type = 'STICK'
rig = bpy.data.objects.new('SeedRig', arm); rig.show_in_front = True; col.objects.link(rig)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode='EDIT')
a = arm.edit_bones.new('a'); a.head = (0, 0, 0); a.tail = (0, 1, 0)
c = arm.edit_bones.new('b'); c.head = (0, 2, 0); c.tail = (0, 3, 0); c.parent = a
bpy.ops.object.mode_set(mode='OBJECT')
for p in rig.pose.bones: p.rotation_mode = 'QUATERNION'

mesh = bpy.data.meshes.new('SeedMesh')
mesh.from_pydata([(0, 0, 0), (1, 0, 0), (0, 1, 0)], [], [(0, 1, 2)])
mesh.uv_layers.new(name='UVMap', do_init=False); mesh.uv_layers.new(name='UV2Map', do_init=False)
mesh.attributes.new('custom_normal', 'FLOAT_VECTOR', 'POINT')
mesh.attributes.new('material_index', 'INT', 'FACE')
obj = bpy.data.objects.new('SeedObject', mesh); col.objects.link(obj); obj.parent = rig
obj.vertex_groups.new(name='a').add([0, 1, 2], 1.0, 'REPLACE')
mod = obj.modifiers.new('Armature', 'ARMATURE'); mod.object = rig

# smallest image which Blender reads as DDS, a single block.
dds = bytearray(128 + 8); struct.pack_into('<7I', dds, 0, 0x20534444, 124, 0x81007, 4, 4, 8, 0); struct.pack_into('<3I', dds, 76, 32, 4, 0x31545844); struct.pack_into('<I', dds, 108, 0x1000)
image = bpy.data.images.new('SeedImage.dds', 8, 8); image.pack(data=bytes(dds), data_len=len(dds)); image.source = 'FILE'
image.filepath_raw = '//textures/SeedImage.dds'; image.alpha_mode = 'CHANNEL_PACKED'

mat = bpy.data.materials.new('SeedMaterial'); mesh.materials.append(mat)
mat.use_backface_culling = True; mat.surface_render_method = 'DITHERED'
tree = mat.node_tree; tree.nodes.clear()
nodes = {}
for kind in ('ShaderNodeTexImage', 'ShaderNodeUVMap', 'ShaderNodeBsdfPrincipled', 'ShaderNodeOutputMaterial', 'ShaderNodeMath', 'ShaderNodeVectorMath', 'ShaderNodeMix', 'ShaderNodeMixShader', 'ShaderNodeAddShader', 'ShaderNodeEmission', 'ShaderNodeBsdfTransparent', 'ShaderNodeNewGeometry', 'ShaderNodeVectorTransform', 'ShaderNodeMapping', 'ShaderNodeValue', 'ShaderNodeRGB', 'ShaderNodeAttribute'):
    nodes[kind] = tree.nodes.new(kind)
nodes['ShaderNodeTexImage'].image = image
nodes['ShaderNodeUVMap'].uv_map = 'UVMap'
nodes['ShaderNodeBsdfPrincipled'].inputs['Specular IOR Level'].default_value = 0.0
tree.links.new(nodes['ShaderNodeUVMap'].outputs[0], nodes['ShaderNodeTexImage'].inputs[0])

action = bpy.data.actions.new('SeedAction'); action.use_fake_user = True
slot = action.slots.new(id_type='OBJECT', name='Seed')
bag = action.layers.new('Layer').strips.new(type='KEYFRAME').channelbag(slot, ensure=True)
curve = bag.fcurves.new('pose.bones["a"].location', index=0, group_name='a')
curve.keyframe_points.insert(0, 0).interpolation = 'LINEAR'
action.use_frame_range = True; action.frame_start = 0; action.frame_end = 1
rig.animation_data_create().action = action; rig.animation_data.action_slot = slot
bpy.ops.wm.save_as_mainfile(filepath=out, compress=False, check_existing=False)
