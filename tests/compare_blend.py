# SPDX-FileCopyrightText: 2026 Tzeentchnet
# SPDX-License-Identifier: MIT
"""Lists what is different between .blend files of the same models, such as from before and after a change.

blender --background --factory-startup --python-exit-code 1 --python compare_blend.py -- <directory> <other directory>
"""

import hashlib
import os
import sys

import bpy
import numpy as np

TOLERANCE = 1e-4


def plain(value):
    """Custom properties and the values of sockets, without anything that is different each time a file is opened."""
    if isinstance(value, (list, tuple)):
        return [plain(entry) for entry in value]

    for method in ('to_list', 'to_dict'):
        if hasattr(value, method):
            return getattr(value, method)()

    if isinstance(value, bpy.types.ID):
        return value.name

    return list(value) if hasattr(value, '__len__') and not isinstance(value, (str, dict)) else value


def read(collection, key, width=1, kind=np.float32):
    out = np.empty(len(collection) * width, dtype=kind)
    collection.foreach_get(key, out)
    return out


def properties_of(owner):
    return sorted((key, repr(plain(value))) for key, value in owner.items())


def drivers_of(owner):
    animation = owner.animation_data
    return sorted(
        (d.data_path, d.array_index, d.driver.expression, [t.data_path for v in d.driver.variables for t in v.targets])
        for d in animation.drivers) if animation else []


def curves_of(action):
    curves = {}
    for bag in (bag for layer in action.layers for strip in layer.strips for bag in strip.channelbags):
        for curve in bag.fcurves:
            points = curve.keyframe_points
            curves[f'{curve.data_path} {curve.array_index}'] = [
                read(points, 'co', 2), sorted({point.interpolation for point in points}), [modifier.type for modifier in curve.modifiers]]

    return curves


def nodes_of(tree):
    names = ('label', 'operation', 'blend_type', 'uv_map', 'attribute_name', 'interpolation', 'extension')
    nodes = [
        (node.bl_idname, [getattr(node, name, None) for name in names], node.image.name if getattr(node, 'image', None) else None,
         [plain(socket.default_value) for socket in (*node.inputs, *node.outputs) if hasattr(socket, 'default_value')],
         [item.name for item in getattr(node, 'enum_items', ())])
        for node in tree.nodes
    ]
    links = sorted((link.from_node.name, link.from_socket.identifier, link.to_node.name, link.to_socket.identifier) for link in tree.links)
    return repr((nodes, links, drivers_of(tree)))


def describe_mesh(obj):
    mesh = obj.data
    kinds = {'FLOAT': ('value', 1, np.float32), 'INT': ('value', 1, np.int32), 'FLOAT_COLOR': ('color', 4, np.float32)}
    return {
        'positions': read(mesh.vertices, 'co', 3),
        'corners': read(mesh.loops, 'vertex_index', 1, np.int32),
        'normals': read(mesh.corner_normals, 'vector', 3),
        'material of faces': read(mesh.polygons, 'material_index', 1, np.int32),
        'materials': [material and material.name for material in mesh.materials],
        'groups': [group.name for group in obj.vertex_groups],
        'weights': np.array([(v.index, g.group, g.weight) for v in mesh.vertices for g in v.groups], dtype=np.float32),
        **{f'UV layer {layer.name}': read(layer.uv, 'vector', 2) for layer in mesh.uv_layers},
        **{f'attribute {a.name}': read(a.data, *kinds[a.data_type]) for a in mesh.attributes if a.name.startswith(('wow_', 'wmo_'))},
    }


def describe_object(obj):
    info = {
        'type': obj.type,
        'parent': [obj.parent and obj.parent.name, obj.parent_type, obj.parent_bone],
        'matrix': np.array(obj.matrix_world, dtype=np.float32),
        'display': [obj.display_type, obj.hide_render, obj.hide_viewport],
        'properties': properties_of(obj),
        'drivers': drivers_of(obj),
        'action': obj.animation_data and obj.animation_data.action and obj.animation_data.action.name,
        'modifiers': [(m.type, m.name, plain(getattr(m, 'object', None)), nodes_of(m.node_group) if m.type == 'NODES' else None) for m in obj.modifiers],
    }
    if obj.type == 'MESH':
        info.update(describe_mesh(obj))
    elif obj.type == 'CAMERA':
        info['lens'] = np.array((obj.data.angle_y, obj.data.clip_start, obj.data.clip_end), dtype=np.float32)
    elif obj.type == 'EMPTY':
        info['empty'] = [obj.empty_display_type, round(obj.empty_display_size, 4)]
    elif obj.type == 'ARMATURE':
        bones = obj.data.bones
        info['bones'] = [(bone.name, bone.parent and bone.parent.name) for bone in bones]
        info['heads'] = read(bones, 'head_local', 3)
        info['tails'] = read(bones, 'tail_local', 3)
        info['pose'] = np.array([(*bone.location, *bone.rotation_quaternion, *bone.scale) for bone in obj.pose.bones], dtype=np.float32)
        info['constraints'] = [
            (bone.name, c.type, c.target and c.target.name, getattr(c, 'lock_axis', None), getattr(c, 'track_axis', None))
            for bone in obj.pose.bones for c in bone.constraints]

    return info


def describe(path):
    bpy.ops.wm.open_mainfile(filepath=path)
    data, scene = bpy.data, bpy.context.scene
    out = {
        'scene': {'camera': scene.camera and scene.camera.name, 'frames': [scene.frame_start, scene.frame_end]},
        'collections': {c.name: sorted(obj.name for obj in c.objects) for c in data.collections},
        'images': {i.name: [*i.size, hashlib.md5(i.packed_file.data).hexdigest() if i.packed_file else None] for i in data.images},
        **{f'object {obj.name}': describe_object(obj) for obj in data.objects},
    }
    for action in data.actions:
        out[f'action {action.name}'] = {
            'frames': np.array(action.frame_range, dtype=np.float32), 'fake user': action.use_fake_user, 'properties': properties_of(action),
            'markers': [(marker.name, marker.frame) for marker in action.pose_markers], **curves_of(action)}

    for material in data.materials:
        tree = material.node_tree
        action = tree.animation_data and tree.animation_data.action
        out[f'material {material.name}'] = {
            'nodes': nodes_of(tree), 'settings': [material.surface_render_method, material.use_backface_culling], **(curves_of(action) if action else {})}

    return out


def is_same(value, other):
    if isinstance(value, np.ndarray) and isinstance(other, np.ndarray):
        return value.shape == other.shape and (not value.size or float(np.abs(value - other).max()) <= TOLERANCE)

    if isinstance(value, list) and isinstance(other, list):
        return len(value) == len(other) and all(is_same(*pair) for pair in zip(value, other))

    return type(value) is type(other) and value == other


def differences(first, second):
    for name in {**first, **second}:
        if name not in first or name not in second:
            yield f'{name} is only in the {"first" if name in first else "second"}'
            continue

        for key in {**first[name], **second[name]}:
            if not is_same(first[name].get(key), second[name].get(key)):
                yield f'{name}: {key}'


def main():
    directory, other = sys.argv[sys.argv.index('--') + 1:]
    files = sorted(
        os.path.relpath(os.path.join(base, file), directory)
        for base, _, names in os.walk(directory) for file in names if file.endswith('.blend'))

    same = 0
    for file in files:
        if not os.path.exists(os.path.join(other, file)):
            print(f'MISSING {file}')
            continue

        first = describe(os.path.join(directory, file))
        found = list(differences(first, describe(os.path.join(other, file))))
        counts = {kind: sum(name.startswith(kind) for name in first) for kind in ('object', 'material', 'action')}
        same += not found
        print(f'{"DIFFERENT" if found else "same"} {file}: ' + ', '.join(f'{count} {kind}s' for kind, count in counts.items()))
        for entry in found[:20]:
            print(f'    {entry}')

    print(f'SAME {same} of {len(files)}')


main()
