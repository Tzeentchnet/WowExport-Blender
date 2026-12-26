# SPDX-FileCopyrightText: 2026 Tzeentchnet
# SPDX-License-Identifier: MIT
"""Lists what is different between .blend files made from glTF and by the prototype.

blender --background --factory-startup --python-exit-code 1 --python compare.py -- <output directory of run.js>
"""

import hashlib
import os
import sys

import bpy
import numpy as np


def plain(value):
    if isinstance(value, list):
        return [plain(entry) for entry in value]

    for method in ('to_list', 'to_dict'):
        if hasattr(value, method):
            return getattr(value, method)()

    return value.name if isinstance(value, bpy.types.ID) else value


def read(collection, key, width, kind=np.float32):
    out = np.empty(len(collection) * width, dtype=kind)
    collection.foreach_get(key, out)
    return out


def curves_of(action):
    out = {}
    for layer in action.layers:
        for strip in layer.strips:
            for bag in strip.channelbags:
                for curve in bag.fcurves:
                    points = curve.keyframe_points
                    out[curve.data_path, curve.array_index] = (
                        read(points, 'co', 2), tuple(p.interpolation for p in points[:2]), tuple(m.type for m in curve.modifiers))
    return out


def tree_of(material):
    tree = material.node_tree
    nodes = [
        (n.bl_idname, n.label, n.image.name if getattr(n, 'image', None) else None, getattr(n, 'operation', None), getattr(n, 'blend_type', None),
         [tuple(s.default_value) if hasattr(s.default_value, '__len__') and not isinstance(s.default_value, str) else s.default_value
          for s in [*n.inputs, *n.outputs] if hasattr(s, 'default_value')])
        for n in tree.nodes
    ]
    links = sorted((l.from_node.name, l.from_socket.identifier, l.to_node.name, l.to_socket.identifier) for l in tree.links)
    animation = tree.animation_data
    drivers = sorted((d.data_path, d.array_index, d.driver.variables[0].targets[0].data_path) for d in animation.drivers) if animation else []
    return repr((nodes, links, drivers, material.surface_render_method, material.use_backface_culling)), curves_of(animation.action) if animation and animation.action else {}


def look(path):
    bpy.ops.wm.open_mainfile(filepath=path)
    data = bpy.data
    info = {'objects': sorted((o.name, o.type, o.parent and o.parent.name, tuple(o.scale), o.hide_render, [m.type for m in o.modifiers],
                               sorted((k, repr(plain(v))) for k, v in o.items()), o.animation_data and o.animation_data.action and o.animation_data.action.name)
                              for o in data.objects)}
    info['collections'] = sorted((c.name, sorted(o.name for o in c.objects)) for c in data.collections)
    info['actions'] = [(a.name, tuple(a.frame_range), a.use_fake_user, sorted((k, repr(plain(v))) for k, v in a.items()),
                        [(m.name, m.frame) for m in a.pose_markers]) for a in sorted(data.actions, key=lambda a: a.name)]
    info['bones'] = [[(b.name, b.parent and b.parent.name) for b in a.bones] for a in data.armatures]
    info['constraints'] = [(b.name, c.type, c.name) for o in data.objects if o.pose for b in o.pose.bones for c in b.constraints]
    info['images'] = sorted((i.name, tuple(i.size), hashlib.md5(i.packed_file.data).hexdigest() if i.packed_file else None) for i in data.images)

    trees = {m.name: tree_of(m) for m in data.materials}
    info['materials'] = {name: tree for name, (tree, _) in trees.items()}

    numbers = {('material', name): curves for name, (_, curves) in trees.items()}
    numbers.update({('action', a.name): curves_of(a) for a in data.actions})
    for armature in data.armatures:
        numbers['bones', armature.name] = {'head': (read(armature.bones, 'head_local', 3),), 'tail': (read(armature.bones, 'tail_local', 3),)}

    for obj in data.objects:
        if obj.type != 'MESH':
            continue

        mesh = obj.data
        info['mesh ' + obj.name] = [len(mesh.vertices), len(mesh.polygons), [m and m.name for m in mesh.materials], [g.name for g in obj.vertex_groups], [u.name for u in mesh.uv_layers]]
        weights = np.array([(v.index, g.group, g.weight) for v in mesh.vertices for g in v.groups], dtype=np.float32).ravel()
        numbers['mesh', obj.name] = {
            'positions': (read(mesh.vertices, 'co', 3),), 'corners': (read(mesh.loops, 'vertex_index', 1, np.int32),),
            'materials': (read(mesh.polygons, 'material_index', 1, np.int32),), 'normals': (read(mesh.corner_normals, 'vector', 3),),
            'weights': (weights,), **{u.name: (read(u.uv, 'vector', 2),) for u in mesh.uv_layers}}

    return info, numbers


def differences(first, second):
    (info, numbers), (other_info, other_numbers) = first, second
    out = [key for key in {**info, **other_info} if info.get(key) != other_info.get(key)]
    largest = 0.0
    for key in {**numbers, **other_numbers}:
        left, right = numbers.get(key, {}), other_numbers.get(key, {})
        if left.keys() != right.keys():
            out.append(f'{key}: has other curves')
            continue

        for name, (values, *rest) in left.items():
            other, *other_rest = right[name]
            if len(values) != len(other) or rest != other_rest:
                out.append(f'{key} {name}: {len(values)} and {len(other)} values, {rest} and {other_rest}')
            elif len(values):
                distance = float(np.abs(values - other).max())
                largest = max(largest, distance)
                if distance > 1e-4:
                    out.append(f'{key} {name}: up to {distance:.2g} apart')

    return out, largest, sum(len(v) for k, v in numbers.items() if k[0] == 'action')


def main():
    directory = sys.argv[sys.argv.index('--') + 1]
    same = curves = actions = 0
    largest = 0.0
    for base, _, files in os.walk(os.path.join(directory, 'gltf')):
        for file in files:
            path = os.path.join(base, file)
            other = os.path.join(directory, 'scene', os.path.relpath(path, os.path.join(directory, 'gltf')))
            if not file.endswith('.blend') or not os.path.exists(other):
                continue

            first = look(path)
            found, distance, count = differences(first, look(other))
            largest = max(largest, distance)
            curves += count
            actions += len(first[0]['actions'])
            if found:
                print('DIFFERENT', file, found[:4])
            else:
                same += 1

    print(f'COMPARED {same} models are the same, with {actions} actions and {curves} curves. Largest difference of a number: {largest:.2g}')


main()
