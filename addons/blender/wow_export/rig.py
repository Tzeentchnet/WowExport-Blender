# SPDX-FileCopyrightText: 2026 Tzeentchnet
# SPDX-License-Identifier: GPL-2.0-or-later
"""Armatures and Actions from the skins/animations of a wow.export glTF."""

import re
from dataclasses import dataclass, field
from itertools import islice

import bpy
import numpy as np
from mathutils import Matrix, Vector

from .geometry import to_z_up
from .materials import linear_color

_ANIM_NAME = re.compile(r'^(.*) \(ID (\d+) variation (\d+)\)$')

_REST = {
    'location': np.zeros(3, dtype=np.float32),
    'rotation_quaternion': np.array((1, 0, 0, 0), dtype=np.float32),
    'scale': np.ones(3, dtype=np.float32),
}
# units per second, and seconds
_ACTION_PROPERTIES = {'moveSpeed': 'wow_move_speed', 'blendIn': 'wow_blend_in', 'blendOut': 'wow_blend_out'}

# units are those of the model and seconds, angles are in radians
_EMITTER_PROPERTIES = {
    'type': 'wow_emitter_type', 'activeInStand': 'wow_active_in_stand', 'blend': 'wow_blend_mode',
    'rate': 'wow_rate', 'rateVariation': 'wow_rate_variation', 'speed': 'wow_speed', 'speedVariation': 'wow_speed_variation',
    'lifespan': 'wow_lifespan', 'lifespanVariation': 'wow_lifespan_variation',
    'verticalRange': 'wow_vertical_range', 'horizontalRange': 'wow_horizontal_range',
    'areaLength': 'wow_area_length', 'areaWidth': 'wow_area_width', 'gravity': 'wow_gravity', 'drag': 'wow_drag',
    'rows': 'wow_texture_rows', 'columns': 'wow_texture_columns',
}
_EMITTER_DESCRIPTIONS = {
    'wow_active_in_stand': 'Whether this emits particles in Stand, others are for certain animations',
    'wow_rate': 'Particles per second',
    'wow_blend_mode': 'Blend mode of the game: 0 opaque, 1 alpha key, 2 alpha, 3 and 4 additive, 5 and 6 multiply, 7 premultiplied',
    'wow_speed_variation': 'Random part of the speed, from 0 to 1',
    'wow_vertical_range': 'Largest angle to the Z axis, in radians',
    'wow_horizontal_range': 'Largest angle around the Z axis, in radians',
    'wow_area_length': 'Length of the plane, or inner radius of the sphere',
    'wow_area_width': 'Width of the plane, or outer radius of the sphere',
    'wow_texture_rows': 'Rows of images in the texture',
    'wow_texture_columns': 'Columns of images in the texture',
}

_PATHS = {'translation': 'location', 'rotation': 'rotation_quaternion', 'scale': 'scale'}

# billboards which only turn around one of their axes: (axis to turn around, axis which faces the camera)
_TURNING_BILLBOARDS = {'x': ('LOCK_X', 'TRACK_NEGATIVE_Z'), 'y': ('LOCK_Y', 'TRACK_NEGATIVE_Z'), 'z': ('LOCK_Z', 'TRACK_X')}


@dataclass
class Rig:
    object: bpy.types.Object
    bone_names: list
    joints: dict  # glTF node index -> bone index
    offsets: list  # translation of each joint node itself
    attachments: dict  # glTF node index of a rigidly attached mesh -> (bone index, rest position)
    points: list  # (name, attachment ID, bone index, rest position) of each attachment point
    emitters: list  # (name, settings, bone index, rest position) of each particle emitter
    billboards: list = field(default_factory=list)  # (bone index, "spherical" or the axis it turns around)
    surfaces: list = field(default_factory=list)  # (property, neutral value, keyframes of each animation, whether these are steps)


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
    emitters = []
    billboards = []
    for index, node in enumerate(skin['joints']):
        billboard = nodes[node].get('extras', {}).get('wow_export', {}).get('billboard')
        if billboard:
            billboards.append((index, billboard))

        for child in nodes[node].get('children', ()):
            info = nodes[child].get('extras', {}).get('wow_export', {})
            attachment_id = info.get('attachment')
            if 'mesh' not in nodes[child] and attachment_id is None and 'particles' not in info:
                continue

            position = to_z_up(np.array([nodes[child].get('translation', (0, 0, 0))], dtype=np.float32))[0]
            position = tuple((heads[index] + position).tolist())
            if 'particles' in info:
                emitters.append((nodes[child]['name'], info['particles'], index, position))
            elif attachment_id is None:
                attachments[child] = (index, position)
            else:
                points.append((nodes[child]['name'], attachment_id, index, position))

    _pose_joints(obj, nodes, joints, parents, heads, bone_names)
    return Rig(obj, bone_names, joints, offsets, attachments, points, emitters, billboards)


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


def _create_empties(rig, collection, display_type, points):
    """Create empties which follow the bones, from the name, bone index and rest position of each."""
    bones = rig.object.data.bones
    heads = np.empty(len(bones) * 3, dtype=np.float32)
    bones.foreach_get('head_local', heads)
    size = max(float(np.ptp(heads.reshape(-1, 3), axis=0).max()) * 0.03, 0.01)

    empties = []
    for name, index, position in points:
        empty = bpy.data.objects.new(name, None)
        empty.empty_display_type = display_type
        empty.empty_display_size = size

        bone = bones[rig.bone_names[index]]
        empty.parent = rig.object
        empty.parent_type = 'BONE'
        empty.parent_bone = bone.name
        # children of bones are relative to the tail. Bones are not rotated, see create_rig().
        empty.location = Vector(position) - bone.tail_local
        collection.objects.link(empty)
        empties.append(empty)

    return empties


def create_attachment_points(rig, collection):
    """Create empties for the user to attach their own objects to."""
    empties = _create_empties(rig, collection, 'ARROWS', [(name, index, position) for name, _, index, position in rig.points])
    for empty, (_, attachment_id, _, _) in zip(empties, rig.points):
        empty['wow_attachment_id'] = attachment_id


def create_particle_emitters(rig, collection, load_image):
    """Create empties with the settings of particle effects, which the user can recreate them from.

    They emit along their Z axis, unless it is in all directions.
    """
    empties = _create_empties(rig, collection, 'SINGLE_ARROW', [(name, index, position) for name, _, index, position in rig.emitters])
    for empty, (_, info, _, _) in zip(empties, rig.emitters):
        for key, name in _EMITTER_PROPERTIES.items():
            if info.get(key) is not None:
                empty[name] = info[key]

        for name, description in _EMITTER_DESCRIPTIONS.items():
            if name in empty:
                empty.id_properties_ui(name).update(description=description)

        images = [load_image(index) if index >= 0 else None for index in info['images']]
        for number, image in enumerate(images, 1):
            if image is not None:
                empty['wow_texture' if number == 1 else f'wow_texture_{number}'] = image

        # as linear colors, like the rest of Blender uses.
        empty['wow_colors'] = [{'time': float(key['time']), 'color': linear_color(key['value'])} for key in info['colors']]
        empty['wow_opacity'] = [{'time': float(key['time']), 'opacity': float(key['value'])} for key in info['opacity']]
        empty['wow_sizes'] = [{'time': float(key['time']), 'size': [float(v) for v in key['value']]} for key in info['sizes']]


def _follow_camera(obj, path, axis, expression, fallbacks):
    """Drive a property of obj with the matrix of the active camera, whichever that is.

    fallbacks are the values without a camera, by the column and row in the matrix. Expressions as simple
    as these do not need permission to run scripts.
    """
    driver = obj.driver_add(path, axis).driver
    driver.type = 'SCRIPTED'
    for name, ((column, row), fallback) in zip('abc', fallbacks.items()):
        variable = driver.variables.new()
        variable.name = name
        variable.type = 'CONTEXT_PROP'
        target = variable.targets[0]
        target.context_property = 'ACTIVE_SCENE'
        target.data_path = f'camera.matrix_world[{column}][{row}]'
        target.use_fallback_value = True
        target.fallback_value = fallback

    driver.expression = expression


def create_billboards(rig, name, collection):
    """Have bones face the active camera, which the game uses for flares, beams and similar.

    They follow an empty, as constraints can only have a certain camera as their target. It is where
    the camera is, with X towards the viewer, Y to the right and Z upwards. Without any camera it is far
    in front of the model, so that everything stays as it is.
    """
    view = bpy.data.objects.new(f'{name}_Billboards', None)
    # still used while hidden, and otherwise part of what is framed by View All.
    view.hide_viewport = view.hide_render = True
    collection.objects.link(view)

    # the angles of a matrix with the Z, X and Y axes of the camera as its columns.
    _follow_camera(view, 'rotation_euler', 0, 'atan2(a, b)', {(0, 2): 0.0, (1, 2): 1.0})
    _follow_camera(view, 'rotation_euler', 1, 'atan2(-c, sqrt(a * a + b * b))', {(0, 2): 0.0, (1, 2): 1.0, (2, 2): 0.0})
    _follow_camera(view, 'rotation_euler', 2, 'atan2(a, b)', {(2, 1): 0.0, (2, 0): 1.0})
    for axis, fallback in enumerate((1000.0, 0.0, 0.0)):
        _follow_camera(view, 'location', axis, 'a', {(3, axis): fallback})

    for index, kind in rig.billboards:
        constraints = rig.object.pose.bones[rig.bone_names[index]].constraints
        if kind in _TURNING_BILLBOARDS:
            constraint = constraints.new('LOCKED_TRACK')
            constraint.lock_axis, constraint.track_axis = _TURNING_BILLBOARDS[kind]
        else:
            constraint = constraints.new('COPY_ROTATION')

        constraint.name = 'Billboard'
        constraint.target = view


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


def add_surface_property(rig, index, track):
    """Create a property for the opacity or tint of surfaces, for Actions to animate and materials to use."""
    obj = rig.object
    if isinstance(track['value'], list):
        name = f'wow_tint_{index}'
        obj[name] = linear_color(track['value'])
        obj.id_properties_ui(name).update(subtype='COLOR', min=0.0, soft_max=1.0, description='Color of a part of the model')
        neutral, convert = (1.0, 1.0, 1.0), linear_color
    else:
        name = f'wow_opacity_{index}'
        obj[name] = float(track['value'])
        obj.id_properties_ui(name).update(min=0.0, max=1.0, description='Opacity of a part of the model')
        neutral, convert = (1.0,), lambda value: (value,)

    keyframes = [entry and (entry['times'], [convert(value) for value in entry['values']]) for entry in track['animations']]
    rig.surfaces.append((name, neutral, keyframes, track['interpolation'] == 'STEP'))
    return name


def _read_loops(gltf, rig):
    """Channels which loop on their own, no matter which animation is playing."""
    loops = gltf.json['skins'][0].get('extras', {}).get('wow_export', {}).get('loops', ())
    return {(rig.joints[loop['node']], loop['path']): loop for loop in loops}


def _create_rest_action(gltf, rig, model_name, channels, loops, fps):
    """An Action holding the rest pose, with a single key for each of the channels.

    Loops are the same in every Action, so these are already part of it. Their duration differs
    from that of the animations, which is why they are repeated by a modifier.
    """
    action = bpy.data.actions.new('Rest')

    slot = action.slots.new(id_type='OBJECT', name=model_name)
    strip = action.layers.new('Layer').strips.new(type='KEYFRAME')
    channelbag = strip.channelbag(slot, ensure=True)

    for bone, path in channels:
        name = rig.bone_names[bone]
        data_path = f'pose.bones["{bpy.utils.escape_identifier(name)}"].{_PATHS[path]}'
        rest = _REST[_PATHS[path]]
        curves = [channelbag.fcurves.new(data_path, index=axis, group_name=name) for axis in range(len(rest))]
        loop = loops.get((bone, path))
        if loop is None:
            _write_curves(curves, np.zeros(1, dtype=np.float32), rest[None, :], False)
            continue

        frames = _write_sampler(gltf, rig, curves, bone, path, loop, fps)
        if len(frames) > 1:
            for curve in curves:
                curve.modifiers.new('CYCLES')

    for name, neutral, _, _ in rig.surfaces:
        curves = [channelbag.fcurves.new(f'["{name}"]', index=axis, group_name='Surfaces') for axis in range(len(neutral))]
        _write_curves(curves, np.zeros(1, dtype=np.float32), np.array([neutral], dtype=np.float32), False)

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


def _write_sampler(gltf, rig, curves, bone, path, sampler, fps):
    """Write the keyframes of a glTF sampler and return their frames."""
    frames = gltf.accessor(sampler['input'])[:, 0] * fps
    values = gltf.accessor(sampler['output'])
    if path == 'translation':
        # exports without bone prefixes include the rest offset.
        values = values - rig.offsets[bone]

    linear = sampler.get('interpolation', 'LINEAR') != 'STEP'
    _write_curves(curves, frames, _convert(path, values), linear)
    return frames


def assign_action(obj, action):
    animation = obj.animation_data or obj.animation_data_create()
    animation.action = action
    if action.slots:
        animation.action_slot = action.slots[0]


def _add_events(action, events, rig, fps):
    """Mark what happens during an Action, such as footsteps, with pose markers.

    Events often happen at the same time, which share a marker as their names would overlap.
    Markers only have a name and a whole frame, so the rest is kept in a custom property.
    """
    entries = []
    markers = {}
    for event in events:
        names = markers.setdefault(round(event['time'] * fps), [])
        if event['name'] not in names:
            names.append(event['name'])

        bone = event.get('bone')
        entries.append({
            'id': event['id'],
            'name': event['name'],
            'time': float(event['time']),
            'data': str(event['data']),  # can be too large for an integer property
            'bone': rig.bone_names[bone] if bone is not None else '',
        })

    for frame, names in markers.items():
        action.pose_markers.new(' + '.join(names)).frame = frame

    if entries:
        action['wow_events'] = entries


def create_actions(gltf, rig, model_name, fps, events=True):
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

    if not animated and not rig.surfaces:
        return []

    # Blender keeps the curves of a bone together, so have the channels in that order as well.
    bone_order = {bone: index for index, bone in enumerate(dict.fromkeys(bone for bone, _ in animated))}
    animated = sorted(animated, key=lambda key: bone_order[key[0]])

    # models have hundreds of animations with over a thousand curves each. Copying an Action is
    # far quicker than creating its curves, and most of them remain in the rest pose. They have
    # to be there, otherwise these channels would keep whatever value the previously active
    # Action left behind.
    loops = _read_loops(gltf, rig)
    rest_action = _create_rest_action(gltf, rig, model_name, animated, loops, fps)

    actions = []
    for index, (animation, channels) in enumerate(zip(animations, channels_of)):
        if not channels and not any(keyframes[index] for _, _, keyframes, _ in rig.surfaces):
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

        info = animation.get('extras', {}).get('wow_export', {})
        for key, name in _ACTION_PROPERTIES.items():
            if key in info:
                action[name] = float(info[key])

        if events:
            _add_events(action, info.get('events', ()), rig, fps)

        curves = iter(action.layers[0].strips[0].channelbag(action.slots[0]).fcurves)

        last_frame = info.get('duration', 0.0) * fps
        for key in animated:
            bone, path = key
            channel_curves = list(islice(curves, len(_REST[_PATHS[path]])))
            sampler = channels.get(key)
            if sampler is None:
                continue

            last_frame = max(last_frame, gltf.json['accessors'][sampler['input']].get('max', [0])[0] * fps)
            if key not in loops:
                frames = _write_sampler(gltf, rig, channel_curves, bone, path, sampler, fps)
                last_frame = max(last_frame, float(frames[-1]))

        for _, neutral, keyframes, step in rig.surfaces:
            surface_curves = list(islice(curves, len(neutral)))
            if keyframes[index]:
                times, values = keyframes[index]
                _write_curves(surface_curves, np.array(times, dtype=np.float32) * fps, np.array(values, dtype=np.float32), not step)

        action.use_frame_range = True
        action.frame_start = 0
        action.frame_end = max(last_frame, 1.0)
        actions.append(action)

    bpy.data.actions.remove(rest_action)
    return actions


def default_action(actions):
    """Prefer Stand, which is animation 0."""
    for action in actions:
        if action.get('wow_animation_id') == 0 and action.get('wow_variation') == 0:
            return action

    return actions[0] if actions else None
