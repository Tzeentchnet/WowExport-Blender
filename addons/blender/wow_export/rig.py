# SPDX-FileCopyrightText: 2026 Tzeentchnet
# SPDX-License-Identifier: GPL-2.0-or-later
"""Armatures and Actions from the skins/animations of a wow.export glTF."""

import re
from dataclasses import dataclass
from itertools import islice

import bpy
import numpy as np
from mathutils import Matrix, Vector

from .geometry import to_z_up

_ANIM_NAME = re.compile(r'^(.*) \(ID (\d+) variation (\d+)\)$')

_REST = {
    'location': np.zeros(3, dtype=np.float32),
    'rotation_quaternion': np.array((1, 0, 0, 0), dtype=np.float32),
    'scale': np.ones(3, dtype=np.float32),
}
_PATHS = {'translation': 'location', 'rotation': 'rotation_quaternion', 'scale': 'scale'}


@dataclass
class Rig:
    object: bpy.types.Object
    bone_names: list
    joints: dict  # glTF node index -> bone index
    offsets: list  # translation of each joint node itself
    attachments: dict  # glTF node index of a rigidly attached mesh -> (bone index, rest position)
    points: list  # (name, attachment ID, bone index, rest position) of each attachment point


def _parent_nodes(nodes):
    return {child: index for index, node in enumerate(nodes) for child in node.get('children', ())}


def _joint_parents(nodes, joints):
    parent_of = _parent_nodes(nodes)
    parents = []

    for node in joints:
        # step over the "_p" prefix nodes, which are not joints themselves.
        node = parent_of.get(node)
        while node is not None and node not in joints:
            node = parent_of.get(node)

        parents.append(-1 if node is None else joints[node])

    return parents


def _bone_lengths(heads, parents):
    """Give each bone the distance to its nearest child, or half its parent's length."""
    lengths = np.full(len(heads), np.inf)
    for index, parent in enumerate(parents):
        if parent >= 0:
            distance = float(np.linalg.norm(heads[index] - heads[parent]))
            if distance > 1e-3:
                lengths[parent] = min(lengths[parent], distance)

    extent = float(np.ptp(heads, axis=0).max()) if len(heads) else 1.0
    fallback = max(extent * 0.03, 0.01)

    for index, parent in enumerate(parents):
        if not np.isfinite(lengths[index]):
            inherited = lengths[parent] * 0.5 if parent >= 0 and np.isfinite(lengths[parent]) else fallback
            lengths[index] = min(max(inherited, 0.005), fallback)

    return lengths


def create_rig(gltf, name, collection):
    skin = gltf.json['skins'][0]
    nodes = gltf.json['nodes']
    joints = {node: index for index, node in enumerate(skin['joints'])}
    parents = _joint_parents(nodes, joints)

    # WoW bones have no rest rotation, so an inverse bind matrix is just -pivot.
    heads = to_z_up(-gltf.accessor(skin['inverseBindMatrices'])[:, 12:15])
    lengths = _bone_lengths(heads, parents)

    armature = bpy.data.armatures.new(name)
    armature.display_type = 'STICK'
    obj = bpy.data.objects.new(name, armature)
    obj.show_in_front = True
    collection.objects.link(obj)

    view_layer = bpy.context.view_layer
    if view_layer.objects.active and view_layer.objects.active.mode != 'OBJECT':
        bpy.ops.object.mode_set(mode='OBJECT')

    view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode='EDIT')

    edit_bones = []
    for index, node in enumerate(skin['joints']):
        bone = armature.edit_bones.new(nodes[node].get('name') or f'bone_{index}')
        bone.head = heads[index]
        # every bone points along +Y with no roll, which makes its rest matrix the
        # identity: pose channels can then be written without a per-bone basis change.
        bone.tail = bone.head + type(bone.head)((0.0, float(lengths[index]), 0.0))
        edit_bones.append(bone)

    for bone, parent in zip(edit_bones, parents):
        if parent >= 0:
            bone.parent = edit_bones[parent]

    bone_names = [bone.name for bone in edit_bones]
    bpy.ops.object.mode_set(mode='OBJECT')

    offsets = [np.array(nodes[node].get('translation', (0, 0, 0)), dtype=np.float32) for node in skin['joints']]

    attachments = {}
    points = []
    for index, node in enumerate(skin['joints']):
        for child in nodes[node].get('children', ()):
            attachment_id = nodes[child].get('extras', {}).get('wow_export', {}).get('attachment')
            if 'mesh' not in nodes[child] and attachment_id is None:
                continue

            position = to_z_up(np.array([nodes[child].get('translation', (0, 0, 0))], dtype=np.float32))[0]
            position = tuple((heads[index] + position).tolist())
            if attachment_id is None:
                attachments[child] = (index, position)
            else:
                points.append((nodes[child]['name'], attachment_id, index, position))

    _pose_joints(obj, nodes, joints, parents, heads, bone_names)
    return Rig(obj, bone_names, joints, offsets, attachments, points)


def _pose_joints(obj, nodes, joints, parents, heads, bone_names):
    """Apply the pose of the joints themselves.

    Exports without animations have one for bones which only place equipment and attachment points.
    """
    parent_of = _parent_nodes(nodes)
    for node, index in joints.items():
        joint = nodes[node]
        translation = np.zeros(3, dtype=np.float32)
        while True:
            translation += nodes[node].get('translation', (0, 0, 0))
            node = parent_of.get(node)
            if node is None or node in joints:
                break

        rest = heads[index] - (heads[parents[index]] if parents[index] >= 0 else 0)
        location = to_z_up(translation[None])[0] - rest

        bone = obj.pose.bones[bone_names[index]]
        if np.abs(location).max() > 1e-4:
            bone.location = location.tolist()

        for path in ('rotation', 'scale'):
            if path in joint:
                values = np.array([joint[path]], dtype=np.float32)
                setattr(bone, _PATHS[path], _convert(path, values)[0].tolist())


def create_attachment_points(rig, collection):
    """Create empties which follow the bones, for the user to attach their own objects to."""
    bones = rig.object.data.bones
    heads = np.empty(len(bones) * 3, dtype=np.float32)
    bones.foreach_get('head_local', heads)
    size = max(float(np.ptp(heads.reshape(-1, 3), axis=0).max()) * 0.03, 0.01)

    for name, attachment_id, index, position in rig.points:
        empty = bpy.data.objects.new(name, None)
        empty.empty_display_type = 'ARROWS'
        empty.empty_display_size = size
        empty['wow_attachment_id'] = attachment_id

        bone = bones[rig.bone_names[index]]
        empty.parent = rig.object
        empty.parent_type = 'BONE'
        empty.parent_bone = bone.name
        # children of bones are relative to the tail. Bones are not rotated, see create_rig().
        empty.location = Vector(position) - bone.tail_local
        collection.objects.link(empty)


def attach_object(obj, rig, bone, position):
    """Have obj follow a single bone, for example a weapon."""
    obj.data.transform(Matrix.Translation(position))
    group = obj.vertex_groups.new(name=rig.bone_names[bone])
    group.add(range(len(obj.data.vertices)), 1.0, 'REPLACE')

    modifier = obj.modifiers.new('Armature', 'ARMATURE')
    modifier.object = rig.object


def skin_object(obj, rig, joints, weights):
    """Bind obj to the rig. joints/weights are (vertices, 4) uint8 arrays."""
    vertices = np.repeat(np.arange(len(joints), dtype=np.int64), 4)
    joints = joints.ravel().astype(np.int64)
    weights = weights.ravel().astype(np.int64)

    # weights are bytes, so far fewer distinct (bone, weight) pairs exist than
    # vertices; assign each pair with one call.
    keep = (weights > 0) & (joints < len(rig.bone_names))
    keys = joints[keep] * 256 + weights[keep]
    order = np.argsort(keys, kind='stable')
    keys, vertices = keys[order], vertices[keep][order]
    pairs, starts = np.unique(keys, return_index=True)

    groups = {}
    for pair, members in zip(pairs.tolist(), np.split(vertices, starts[1:]) if len(pairs) else ()):
        bone, weight = divmod(pair, 256)
        if bone not in groups:
            groups[bone] = obj.vertex_groups.new(name=rig.bone_names[bone])

        groups[bone].add(members.tolist(), weight / 255.0, 'ADD')

    modifier = obj.modifiers.new('Armature', 'ARMATURE')
    modifier.object = rig.object


def _convert(path, values):
    """glTF channel values -> Blender pose channel values."""
    values = values.astype(np.float32)

    if path == 'translation':
        return to_z_up(values)

    if path == 'scale':
        return values[:, (0, 2, 1)]

    quats = np.empty_like(values)
    quats[:, 0] = values[:, 3]
    quats[:, 1:] = to_z_up(values[:, :3])

    # f-curves interpolate per component, so keep neighbours in one hemisphere.
    if len(quats) > 1:
        flips = np.where(np.einsum('ij,ij->i', quats[1:], quats[:-1]) < 0, -1.0, 1.0)
        quats[1:] *= np.cumprod(flips)[:, None].astype(np.float32)

    return quats


def _create_rest_action(rig, model_name, channels):
    """An Action holding the rest pose, with a single key for each of the channels."""
    action = bpy.data.actions.new('Rest')

    slot = action.slots.new(id_type='OBJECT', name=model_name)
    strip = action.layers.new('Layer').strips.new(type='KEYFRAME')
    channelbag = strip.channelbag(slot, ensure=True)

    for bone, path in channels:
        name = rig.bone_names[bone]
        data_path = f'pose.bones["{bpy.utils.escape_identifier(name)}"].{_PATHS[path]}'
        rest = _REST[_PATHS[path]]
        _write_curves([
            channelbag.fcurves.new(data_path, index=axis, group_name=name) for axis in range(len(rest))
        ], np.zeros(1, dtype=np.float32), rest[None, :], False)

    return action


def _write_curves(curves, frames, values, linear):
    count = len(frames)
    co = np.empty(count * 2, dtype=np.float32)
    co[0::2] = frames
    interpolation = np.full(count, 1 if linear else 0, dtype=np.int32)

    for axis, curve in enumerate(curves):
        co[1::2] = values[:, axis]
        curve.keyframe_points.add(count - len(curve.keyframe_points))
        curve.keyframe_points.foreach_set('co', co)
        curve.keyframe_points.foreach_set('interpolation', interpolation)
        curve.update()


def assign_action(obj, action):
    animation = obj.animation_data or obj.animation_data_create()
    animation.action = action
    if action.slots:
        animation.action_slot = action.slots[0]


def create_actions(gltf, rig, model_name, fps):
    """Create one Action per animation and return them."""
    animations = gltf.json.get('animations', ())
    channels_of = []
    animated = {}

    for animation in animations:
        channels = {}
        for channel in animation['channels']:
            target = channel['target']
            bone = rig.joints.get(target['node'])
            if bone is not None and target['path'] in _PATHS:
                channels[(bone, target['path'])] = animation['samplers'][channel['sampler']]

        channels_of.append(channels)
        animated.update(dict.fromkeys(channels))

    if not animated:
        return []

    # Blender keeps the curves of a bone together, so have the channels in that order as well.
    bone_order = {bone: index for index, bone in enumerate(dict.fromkeys(bone for bone, _ in animated))}
    animated = sorted(animated, key=lambda key: bone_order[key[0]])

    # models have hundreds of animations with over a thousand curves each. Copying an Action is
    # far quicker than creating its curves, and most of them remain in the rest pose. They have
    # to be there, otherwise these channels would keep whatever value the previously active
    # Action left behind.
    rest_action = _create_rest_action(rig, model_name, animated)

    actions = []
    for animation, channels in zip(animations, channels_of):
        if not channels:
            continue

        match = _ANIM_NAME.match(animation['name'])
        label, anim_id, variation = match.groups() if match else (animation['name'], None, '0')
        suffix = f'_{variation}' if variation != '0' else ''

        action = rest_action.copy()
        action.name = f'{model_name}_{label}{suffix}'
        action.use_fake_user = True
        if anim_id is not None:
            action['wow_animation_id'] = int(anim_id)
            action['wow_variation'] = int(variation)

        curves = iter(action.layers[0].strips[0].channelbag(action.slots[0]).fcurves)

        duration = 0.0
        for key in animated:
            bone, path = key
            channel_curves = list(islice(curves, len(_REST[_PATHS[path]])))
            sampler = channels.get(key)
            if sampler is None:
                continue

            times = gltf.accessor(sampler['input'])[:, 0]
            duration = max(duration, gltf.json['accessors'][sampler['input']].get('max', [0])[0], float(times[-1]))
            values = gltf.accessor(sampler['output'])
            if path == 'translation':
                # exports without bone prefixes include the rest offset.
                values = values - rig.offsets[bone]

            linear = sampler.get('interpolation', 'LINEAR') != 'STEP'
            _write_curves(channel_curves, times * fps, _convert(path, values), linear)

        action.use_frame_range = True
        action.frame_start = 0
        action.frame_end = max(duration * fps, 1.0)
        actions.append(action)

    bpy.data.actions.remove(rest_action)
    return actions


def default_action(actions):
    """Prefer Stand, which is animation 0."""
    for action in actions:
        if action.get('wow_animation_id') == 0 and action.get('wow_variation') == 0:
            return action

    return actions[0] if actions else None
