# SPDX-FileCopyrightText: 2026 Tzeentchnet
# SPDX-License-Identifier: MIT
"""Compares a file of the prototype with that of the current export, as Blender sees them.

blender --background --factory-startup --python-exit-code 1 --python compare.py -- <current.blend> <direct.blend>
"""

import sys

import bpy
import numpy as np


def read(items, key, width):
    values = np.empty(len(items) * width, dtype=np.float32)
    items.foreach_get(key, values)
    return values.reshape(-1, width)


def describe_tree(tree):
    links = sorted((l.from_node.bl_idname, l.from_socket.name, l.to_node.bl_idname, l.to_socket.name) for l in tree.links)
    return sorted(node.bl_idname for node in tree.nodes), links


def describe(path):
    bpy.ops.wm.open_mainfile(filepath=path)
    result = {}
    obj = next(o for o in bpy.context.view_layer.objects if o.type == 'MESH')
    mesh = obj.data
    # True means that Blender had to correct something.
    result['mesh is invalid'] = mesh.validate(verbose=True)

    # vertices can be in another order, so go by the corners of faces, which are in the same one.
    corners = np.empty(len(mesh.loops), dtype=np.int32)
    mesh.loops.foreach_get('vertex_index', corners)
    result['faces'] = len(mesh.polygons)
    result['vertices'] = len(mesh.vertices)
    result['edges'] = len(mesh.edges)
    result['positions'] = read(mesh.vertices, 'co', 3)[corners]
    result['normals'] = read(mesh.corner_normals, 'vector', 3)
    for layer in mesh.uv_layers:
        result[f'uv {layer.name}'] = read(layer.uv, 'vector', 2)

    names = [group.name for group in obj.vertex_groups]
    weights = [sorted((names[g.group], round(g.weight, 5)) for g in v.groups) for v in mesh.vertices]
    result['weights'] = [weights[corner] for corner in corners.tolist()]
    slots = np.empty(len(mesh.polygons), dtype=np.int32)
    mesh.polygons.foreach_get('material_index', slots)
    result['materials of faces'] = [mesh.materials[slot].name.split('.')[0] for slot in slots.tolist()]
    result['node trees'] = {m.name: describe_tree(m.node_tree) for m in mesh.materials}

    images = {}
    for image in bpy.data.images:
        if image.packed_file:
            images[image.name] = (tuple(image.size), image.depth, image.colorspace_settings.name, image.alpha_mode, hash(bytes(image.packed_file.data)))
            assert len(image.pixels) > 0
    result['images'] = images

    rig = obj.parent
    if rig is None:
        return result

    result['bones'] = [(b.name, b.parent.name if b.parent else None) for b in rig.data.bones]
    result['bone positions'] = np.array([[*b.head_local, *b.tail_local] for b in rig.data.bones], dtype=np.float32)

    actions = {}
    for action in bpy.data.actions:
        if not action.slots:
            continue
        bag = action.layers[0].strips[0].channelbag(action.slots[0])
        curves = {}
        for curve in bag.fcurves:
            points = curve.keyframe_points
            curves[curve.data_path, curve.array_index] = (read(points, 'co', 2), [p.interpolation for p in points][:1], len(curve.modifiers), curve.group.name)
        actions[action.name] = (tuple(action.frame_range), curves)
    result['actions'] = actions

    # what it looks like when playing, for a few frames of some of the actions.
    animated = {}
    for name in sorted(actions)[:: max(len(actions) // 8, 1)]:
        rig.animation_data.action = bpy.data.actions[name]
        rig.animation_data.action_slot = bpy.data.actions[name].slots[0]
        for part in (0.0, 0.37, 0.8):
            bpy.context.scene.frame_set(int(actions[name][0][1] * part))
            evaluated = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
            animated[f'{name} at {part}'] = read(evaluated.data.vertices, 'co', 3)[corners]
    result['posed'] = animated
    return result


def difference(a, b):
    if isinstance(a, np.ndarray):
        return f'shapes {a.shape} and {b.shape}' if a.shape != b.shape else (float(np.abs(a - b).max()) if a.size else 0.0)
    return 0.0 if a == b else 'different'


def main():
    current, direct = (describe(path) for path in sys.argv[sys.argv.index('--') + 1:][:2])
    ok = True

    def report(name, value, tolerance=1e-4):
        nonlocal ok
        good = not isinstance(value, str) and value <= tolerance
        ok = ok and good
        print(f'COMPARE {"ok  " if good else "DIFF"} {name}: {value}')

    for name in sorted({*current, *direct}):
        a, b = current.get(name), direct.get(name)
        if name == 'actions':
            report('names of actions', 0.0 if a.keys() == b.keys() else f'only current {sorted(a.keys() - b.keys())[:5]}, only direct {sorted(b.keys() - a.keys())[:5]}')
            common = [k for k in a if k in b]
            report('ranges of actions', max((abs(x - y) for k in common for x, y in zip(a[k][0], b[k][0])), default=0.0), 1e-3)
            report('curves', next((f'{k}: {len(a[k][1])} and {len(b[k][1])}' for k in common if a[k][1].keys() != b[k][1].keys()), 0.0))
            worst = [difference(a[k][1][c][0], b[k][1][c][0]) for k in common for c in a[k][1] if c in b[k][1]]
            report('keyframes', next((w for w in worst if isinstance(w, str)), max((w for w in worst if not isinstance(w, str)), default=0.0)), 1e-3)
            other = [(k, c) for k in common for c in a[k][1] if c in b[k][1] and a[k][1][c][1:] != b[k][1][c][1:]]
            report('settings of curves', 0.0 if not other else f'{len(other)} differ, such as {other[0]}: {a[other[0][0]][1][other[0][1]][1:]} and {b[other[0][0]][1][other[0][1]][1:]}')
            print('COMPARE      total curves', sum(len(v[1]) for v in b.values()), 'actions', len(b))
        elif name == 'posed':
            report(name, max((difference(a[k], b[k]) for k in a if k in b), default='nothing'), 1e-3)
        elif name == 'mesh is invalid':
            report(name, 0.0 if not b else 'Blender had to correct the direct file')
        elif name == 'node trees':
            for material in sorted({*a, *b}):
                same = a.get(material) == b.get(material)
                report(f'nodes of {material}', 0.0 if same else f'{len(a.get(material, [[]])[0])} and {len(b.get(material, [[]])[0])} nodes')
        else:
            value = difference(a, b)
            report(name, value if value != 'different' else (f'{a} and {b}' if isinstance(a, (int, dict)) else value))

    print('COMPARE RESULT', 'same' if ok else 'different')


main()
