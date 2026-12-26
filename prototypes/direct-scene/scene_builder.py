# SPDX-FileCopyrightText: 2026 Tzeentchnet
# SPDX-License-Identifier: GPL-2.0-or-later
"""Prototype: builds a model from the description of scene-writer.js, instead of from a glTF file.

Materials, meshes and Actions are those of the extension. Only what reads glTF is replaced.
"""

import json
import struct
from itertools import islice

import bpy
import numpy as np
from wow_export import materials, rig
from wow_export.geometry import build_mesh, to_z_up
from wow_export.importer import _create_track, _display_name, _gltf_layer

MAGIC = b'WOWSCENE'
_PATHS = ('location', 'rotation_quaternion', 'scale')


class Scene:
    def __init__(self, data):
        length, = struct.unpack_from('<I', data, len(MAGIC))
        start = len(MAGIC) + 4
        self.info = json.loads(data[start:start + length])
        self._blocks = memoryview(data)[start + length:]

    def bytes(self, name):
        offset, size, _, _ = (*self.info['blocks'][name], None, None)[:4]
        return self._blocks[offset:offset + size]

    def array(self, name):
        _, _, kind, width = self.info['blocks'][name]
        return np.frombuffer(self.bytes(name), dtype=f'<{kind}').reshape(-1, width)


def _create_rig(scene, name, collection):
    """See rig.create_rig(), which has to find all of this in the nodes of a glTF file."""
    bones = scene.info['bones']
    parents = [bone['parent'] for bone in bones]
    heads = to_z_up(scene.array('pivots'))
    lengths = rig._bone_lengths(heads, parents)

    armature = bpy.data.armatures.new(name)
    armature.display_type = 'STICK'
    obj = bpy.data.objects.new(name, armature)
    obj.show_in_front = True
    collection.objects.link(obj)

    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode='EDIT')
    edit_bones = []
    for info, head, length in zip(bones, heads, lengths):
        bone = armature.edit_bones.new(info['name'])
        bone.head = head
        bone.tail = bone.head + type(bone.head)((0.0, float(length), 0.0))
        edit_bones.append(bone)

    for bone, parent in zip(edit_bones, parents):
        if parent >= 0:
            bone.parent = edit_bones[parent]

    names = [bone.name for bone in edit_bones]
    bpy.ops.object.mode_set(mode='OBJECT')
    billboards = [(i, bone['billboard']) for i, bone in enumerate(bones) if bone.get('billboard')]
    return rig.Rig(obj, names, {}, [], {}, [], [], billboards)


class _Keyframes:
    """All keyframes of a kind of channel, converted at once instead of for each animation and bone."""

    def __init__(self, times, values, starts, path, fps):
        if path == 'location':
            values = to_z_up(values)
        elif path == 'scale':
            values = values[:, (0, 2, 1)]
        elif len(values):
            quats = np.empty_like(values)
            quats[:, 0] = values[:, 3]
            quats[:, 1:] = to_z_up(values[:, :3])

            # neighbours have to be in one hemisphere, see rig._convert(). Every channel starts anew.
            flips = np.ones(len(quats), dtype=np.float32)
            flips[1:][np.einsum('ij,ij->i', quats[1:], quats[:-1]) < 0] = -1
            flips[starts] = 1
            signs = np.cumprod(flips)
            first = np.zeros(len(quats), dtype=np.int64)
            first[starts] = starts
            values = quats * (signs * signs[np.maximum.accumulate(first)])[:, None]

        self.frames = times[:, 0] * fps
        self.axes = []
        for axis in range(values.shape[1]):
            co = np.empty(len(values) * 2, dtype=np.float32)
            co[0::2] = self.frames
            co[1::2] = values[:, axis]
            self.axes.append(co)

    def write(self, curves, first, count, interpolation):
        for curve, co in zip(curves, self.axes):
            points = curve.keyframe_points
            points.add(count - len(points))
            points.foreach_set('co', co[first * 2:(first + count) * 2])
            points.foreach_set('interpolation', interpolation[:count])
            curve.update()


def _create_actions(scene, skeleton, name, fps, events):
    """See rig.create_actions()."""
    info = scene.info
    channels = scene.array('channels')
    loops = info['loops']

    every = [(track, first) for _, _, track, first, _, _ in channels.tolist()] + [(track, first) for _, track, first, _, _ in loops]
    pools = [
        _Keyframes(scene.array(f'times{i}'), scene.array(f'values{i}'), np.array([f for t, f in every if t == i], dtype=np.int64), path, fps)
        for i, path in enumerate(_PATHS)
    ]
    longest = max([1, *(row[4] for row in channels.tolist()), *(row[3] for row in loops)])
    interpolations = np.ones(longest, dtype=np.int32), np.zeros(longest, dtype=np.int32)

    by_animation = {}
    animated = {}
    for animation, bone, track, first, count, step in channels.tolist():
        by_animation.setdefault(animation, {})[bone, track] = first, count, step
        animated[bone, track] = None

    looping = {(bone, track): (first, count, step) for bone, track, first, count, step in loops}
    animated.update(dict.fromkeys(looping))
    if not animated and not skeleton.surfaces:
        return []

    animated = sorted(animated)
    rest_action = bpy.data.actions.new('Rest')
    slot = rest_action.slots.new(id_type='OBJECT', name=name)
    channelbag = rest_action.layers.new('Layer').strips.new(type='KEYFRAME').channelbag(slot, ensure=True)
    for bone, track in animated:
        bone_name = skeleton.bone_names[bone]
        path = f'pose.bones["{bpy.utils.escape_identifier(bone_name)}"].{_PATHS[track]}'
        rest = rig._REST[_PATHS[track]]
        curves = [channelbag.fcurves.new(path, index=axis, group_name=bone_name) for axis in range(len(rest))]
        loop = looping.get((bone, track))
        if loop is None:
            rig._write_curves(curves, np.zeros(1, dtype=np.float32), rest[None, :], False)
            continue

        first, count, step = loop
        pools[track].write(curves, first, count, interpolations[step])
        if count > 1:
            for curve in curves:
                curve.modifiers.new('CYCLES')

    for surface, neutral, _, _ in skeleton.surfaces:
        curves = [channelbag.fcurves.new(f'["{surface}"]', index=axis, group_name='Surfaces') for axis in range(len(neutral))]
        rig._write_curves(curves, np.zeros(1, dtype=np.float32), np.array([neutral], dtype=np.float32), False)

    actions = []
    for index, animation in enumerate(info['animations']):
        own = by_animation.get(index, {})
        if not animation['is_moving'] and not any(keyframes[index] for _, _, keyframes, _ in skeleton.surfaces):
            continue

        action = rest_action.copy()
        suffix = f'_{animation["variation"]}' if animation['variation'] else ''
        action.name = f'{name}_{animation["name"]}{suffix}'
        action.use_fake_user = True
        action['wow_animation_id'] = animation['id']
        action['wow_variation'] = animation['variation']
        for key, property_name in rig._ACTION_PROPERTIES.items():
            if key in animation:
                action[property_name] = float(animation[key])

        if events:
            rig._add_events(action, animation['events'], skeleton, fps)

        curves = iter(action.layers[0].strips[0].channelbag(action.slots[0]).fcurves)
        last_frame = animation['duration'] * fps
        for key in animated:
            channel_curves = list(islice(curves, len(rig._REST[_PATHS[key[1]]])))
            if key in own:
                first, count, step = own[key]
                pools[key[1]].write(channel_curves, first, count, interpolations[step])
                last_frame = max(last_frame, float(pools[key[1]].frames[first + count - 1]))

        for _, neutral, keyframes, step in skeleton.surfaces:
            surface_curves = list(islice(curves, len(neutral)))
            if keyframes[index]:
                times, values = keyframes[index]
                rig._write_curves(surface_curves, np.array(times, dtype=np.float32) * fps, np.array(values, dtype=np.float32), not step)

        action.use_frame_range = True
        action.frame_start = 0
        action.frame_end = max(last_frame, 1.0)
        actions.append(action)

    bpy.data.actions.remove(rest_action)
    return actions


def _create_tracks(scene, skeleton):
    tracks = []
    for index, track in enumerate(scene.info['surfaces']):
        loop = track.get('loop') or {'times': (), 'values': ()}
        source = (skeleton.object, rig.add_surface_property(skeleton, index, track)) if skeleton and 'animations' in track else ()
        tracks.append(_create_track(track['value'], [t * 1000 for t in loop['times']], loop['values'], track.get('interpolation') == 'STEP', source))

    return tracks


def build(importer, data, name):
    """The equivalent of Importer._import_gltf()."""
    scene = Scene(data)
    info = scene.info
    collection = importer._child_collection(importer.collection, name)
    skeleton = _create_rig(scene, name, collection) if 'bones' in info else None
    tracks = _create_tracks(scene, skeleton)

    images = {}

    def load(index):
        if index not in images:
            images[index] = materials.embedded_image(_display_name(info['images'][index]), bytes(scene.bytes(f'image{index}')))

        return images[index]

    parts = []
    for index, mesh in enumerate(info['meshes']):
        state = mesh.get('state')
        sources = [i if i >= 0 else None for i in state['images']] if state else [mesh['image']]
        material_name = mesh['material'] if sources and sources[0] is not None else 'Untextured'
        layers = [_gltf_layer(state, sources, tracks)] if state else []
        for layer in (state or {}).get('layers', ()):
            layers.append(_gltf_layer(layer, [i if i >= 0 else None for i in layer['images']], tracks))

        material = None
        if info['images']:
            material = importer._m2_material(material_name, load, layers) if layers else importer._cached(
                ('scene', mesh['image']), lambda index=mesh['image']: materials.create_textured_material(info['images'][index], load(index), importer.settings))

        parts.append((f'{info["name"]}_{mesh["name"]}', scene.array(f'triangles{index}').astype(np.int32), material))

    uvs = []
    for index in range(info['uvs']):
        uv = scene.array(f'uv{index}').copy()
        uv[:, 1] = 1.0 - uv[:, 1]
        uvs.append(uv)

    root = skeleton.object if skeleton else None
    if parts:
        object_name = parts[0][0] if len(parts) == 1 else name
        mesh, used = build_mesh(
            object_name, to_z_up(scene.array('positions')), to_z_up(scene.array('normals')), uvs, [(triangles, material) for _, triangles, material in parts])
        obj = bpy.data.objects.new(object_name, mesh)
        collection.objects.link(obj)
        obj.parent = root
        root = root or obj
        if skeleton:
            rig.skin_object(obj, skeleton, scene.array('joints')[used], scene.array('weights')[used])

    if skeleton:
        if skeleton.billboards:
            rig.create_billboards(skeleton, name, collection)

        active = rig.default_action(_create_actions(scene, skeleton, name, importer.fps, importer.settings.import_events))
        if active is not None:
            rig.assign_action(skeleton.object, active)

    if root is not None:
        root.scale = (info['scale'],) * 3
        importer.objects.append(root)

    return root
