# SPDX-FileCopyrightText: 2026 Tzeentchnet
# SPDX-License-Identifier: GPL-2.0-or-later
"""Armatures and Actions from the bones and animations of a model."""

from dataclasses import dataclass, field
from itertools import islice

import bpy
import numpy as np
from mathutils import Matrix, Vector

from .geometry import to_z_up
from .materials import linear_color
from .scene import ROTATION, SCALE, TRACK_WIDTHS, TRANSLATION
from .space import Space

# properties of bones for each kind of track, and their value at rest.
_PROPERTIES = ('location', 'rotation_quaternion', 'scale')
_REST = (
    np.zeros(3, dtype=np.float32),
    np.array((1, 0, 0, 0), dtype=np.float32),
    np.ones(3, dtype=np.float32),
)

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

# billboards which only turn around one of their axes: (axis to turn around, axis which faces the camera)
# None stands for the front of the model.
_TURNING_BILLBOARDS = {'x': ('LOCK_X', 'TRACK_NEGATIVE_Z'), 'y': ('LOCK_Y', 'TRACK_NEGATIVE_Z'), 'z': ('LOCK_Z', None)}
_FRONT_TRACKS = {'+X': 'TRACK_X', '+Y': 'TRACK_Y', '-Y': 'TRACK_NEGATIVE_Y'}

# axes of the camera, and their sign, which the X, Y and Z axes of billboards have to have for each front. The
# front faces the viewer, which is Z of the camera.
_FACING_AXES = {'+X': ((2, 1), (0, 1), (1, 1)), '+Y': ((0, -1), (2, 1), (1, 1)), '-Y': ((0, 1), (2, -1), (1, 1))}


@dataclass
class Rig:
    object: bpy.types.Object
    bone_names: list
    surfaces: list = field(default_factory=list)  # (property, neutral value, keyframes of each animation, whether these are steps)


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


def create_rig(bones, name, collection):
    parents = [bone.parent for bone in bones]
    heads = to_z_up(np.array([bone.pivot for bone in bones], dtype=np.float32))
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
    for bone, head, length in zip(bones, heads, lengths):
        edit_bone = armature.edit_bones.new(bone.name)
        edit_bone.head = head
        # every bone points along +Y with no roll, which makes its rest matrix the
        # identity: pose channels can then be written without a per-bone basis change.
        edit_bone.tail = edit_bone.head + Vector((0.0, float(length), 0.0))
        edit_bones.append(edit_bone)

    for edit_bone, parent in zip(edit_bones, parents):
        if parent >= 0:
            edit_bone.parent = edit_bones[parent]

    bone_names = [edit_bone.name for edit_bone in edit_bones]
    bpy.ops.object.mode_set(mode='OBJECT')

    for bone, bone_name in zip(bones, bone_names):
        for kind, key in ((TRANSLATION, 'translation'), (ROTATION, 'rotation'), (SCALE, 'scale')):
            if key in bone.pose:
                values = _convert(kind, np.array([bone.pose[key]], dtype=np.float32))
                setattr(obj.pose.bones[bone_name], _PROPERTIES[kind], values[0].tolist())

    return Rig(obj, bone_names)


def _position(values):
    return to_z_up(np.array([values], dtype=np.float32))[0].tolist()


def _create_empties(rig, collection, display_type, points):
    """Create empties which follow the bones."""
    bones = rig.object.data.bones
    heads = np.empty(len(bones) * 3, dtype=np.float32)
    bones.foreach_get('head_local', heads)
    size = max(float(np.ptp(heads.reshape(-1, 3), axis=0).max()) * 0.03, 0.01)

    empties = []
    for point in points:
        empty = bpy.data.objects.new(point.name, None)
        empty.empty_display_type = display_type
        empty.empty_display_size = size

        bone = bones[rig.bone_names[point.bone]]
        empty.parent = rig.object
        empty.parent_type = 'BONE'
        empty.parent_bone = bone.name
        # children of bones are relative to the tail. Bones are not rotated, see create_rig().
        empty.location = Vector(_position(point.position)) - bone.tail_local
        if point.rotation:
            empty.rotation_mode = 'QUATERNION'
            empty.rotation_quaternion = _convert(ROTATION, np.array([point.rotation], dtype=np.float32))[0].tolist()

        collection.objects.link(empty)
        empties.append(empty)

    return empties


def create_attachment_points(rig, points, collection):
    """Create empties for the user to attach their own objects to."""
    for empty, point in zip(_create_empties(rig, collection, 'ARROWS', points), points):
        empty['wow_attachment_id'] = point.info


def create_particle_emitters(rig, points, collection, load_image):
    """Create empties with the settings of particle effects, which the user can recreate them from.

    They emit along their Z axis, unless it is in all directions.
    """
    for empty, point in zip(_create_empties(rig, collection, 'SINGLE_ARROW', points), points):
        info = point.info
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


def create_billboards(rig, bones, name, collection, front='+X'):
    """Have bones face the active camera, which the game uses for flares, beams and similar.

    They follow an empty, as constraints can only have a certain camera as their target. It is where
    the camera is, with the front of the model towards the viewer and Z upwards. Without any camera it is
    far in front of the model, so that everything stays as it is.
    """
    view = bpy.data.objects.new(f'{name}_Billboards', None)
    # still used while hidden, and otherwise part of what is framed by View All.
    view.hide_viewport = view.hide_render = True
    collection.objects.link(view)

    # the angles of a matrix with axes of the camera as its columns, which are the axes of the empty.
    axes = _FACING_AXES[front]
    x, y = ('-' if sign < 0 else '' for _, sign in axes[:2])

    def entry(axis, row):
        column, sign = axes[axis]
        return (column, row), float(sign) if row == axis else 0.0

    _follow_camera(view, 'rotation_euler', 0, f'atan2({y}a, b)', dict((entry(1, 2), entry(2, 2))))
    _follow_camera(view, 'rotation_euler', 1, f'atan2({"" if x else "-"}c, sqrt(a * a + b * b))', dict((entry(1, 2), entry(2, 2), entry(0, 2))))
    _follow_camera(view, 'rotation_euler', 2, f'atan2({x}a, {x}b)', dict((entry(0, 1), entry(0, 0))))
    for axis, fallback in enumerate(Space(front=front).directions(np.array([(1000.0, 0.0, 0.0)]))[0].tolist()):
        _follow_camera(view, 'location', axis, 'a', {(3, axis): fallback})

    for bone, bone_name in zip(bones, rig.bone_names):
        if not bone.billboard:
            continue

        constraints = rig.object.pose.bones[bone_name].constraints
        if bone.billboard in _TURNING_BILLBOARDS:
            constraint = constraints.new('LOCKED_TRACK')
            constraint.lock_axis, track_axis = _TURNING_BILLBOARDS[bone.billboard]
            constraint.track_axis = track_axis or _FRONT_TRACKS[front]
        else:
            constraint = constraints.new('COPY_ROTATION')

        constraint.name = 'Billboard'
        constraint.target = view


def attach_object(obj, rig, bone, position):
    """Have obj follow a single bone, for example a weapon."""
    obj.data.transform(Matrix.Translation(_position(position)))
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


def _convert(kind, values, starts=(0,)):
    """Convert the values of tracks to those of bones. starts are the rows where another track begins."""
    if kind == TRANSLATION:
        return to_z_up(values)

    if kind == SCALE:
        return values[:, (0, 2, 1)]

    quats = np.empty_like(values)
    quats[:, 0] = values[:, 3]
    quats[:, 1:] = to_z_up(values[:, :3])
    if len(quats) < 2:
        return quats

    # f-curves interpolate per component, so keep neighbours in one hemisphere.
    starts = np.asarray(starts, dtype=np.int64)
    is_flipped = np.zeros(len(quats), dtype=bool)
    is_flipped[1:] = np.einsum('ij,ij->i', quats[1:], quats[:-1]) < 0
    is_flipped[starts] = False

    # only those since the start of the same track matter.
    start_of = np.zeros(len(quats), dtype=np.int64)
    start_of[starts] = starts
    flips = np.cumsum(is_flipped)
    flips -= flips[np.maximum.accumulate(start_of)]
    quats[flips % 2 == 1] *= -1
    return quats


def _write_curves(curves, frames, values, is_step):
    interpolation = np.full(len(frames), 0 if is_step else 1, dtype=np.int32)
    for curve, axis in zip(curves, values.T):
        _write_curve(curve, _keyframes(frames, axis), interpolation)


def _keyframes(frames, values):
    co = np.empty(len(frames) * 2, dtype=np.float32)
    co[0::2] = frames
    co[1::2] = values
    return co


def _write_curve(curve, co, interpolation):
    points = curve.keyframe_points
    points.add(len(interpolation) - len(points))
    points.foreach_set('co', co)
    points.foreach_set('interpolation', interpolation)
    curve.update()


class _Tracks:
    """The tracks of all bones and animations of the same kind.

    There can be a hundred thousand of them with a few keyframes each, so it is far quicker to convert all
    at once. A track is its first keyframe, the number of keyframes, and whether these are steps.
    """

    def __init__(self, kind, keyframes, tracks, fps):
        self.frames = keyframes.times[:, 0] * fps
        values = _convert(kind, keyframes.values, [first for first, _, _ in tracks])
        self._axes = [_keyframes(self.frames, axis) for axis in values.T]

        longest = max((count for _, count, _ in tracks), default=0)
        self._linear = np.ones(longest, dtype=np.int32)
        self._steps = np.zeros(longest, dtype=np.int32)

    def write(self, curves, track):
        """Write a track to the curves of a bone, and return its last frame."""
        first, count, is_step = track
        interpolation = (self._steps if is_step else self._linear)[:count]
        for curve, co in zip(curves, self._axes):
            _write_curve(curve, co[first * 2:(first + count) * 2], interpolation)

        return float(self.frames[first + count - 1])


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


def _create_rest_action(rig, model_name, animated, tracks, loops):
    """An Action holding the rest pose, with a single key for each of the channels.

    Loops are the same in every Action, so these are already part of it. Their duration differs
    from that of the animations, which is why they are repeated by a modifier.
    """
    action = bpy.data.actions.new('Rest')

    slot = action.slots.new(id_type='OBJECT', name=model_name)
    strip = action.layers.new('Layer').strips.new(type='KEYFRAME')
    channelbag = strip.channelbag(slot, ensure=True)
    start = np.zeros(1, dtype=np.float32)

    for bone, kind in animated:
        name = rig.bone_names[bone]
        data_path = f'pose.bones["{bpy.utils.escape_identifier(name)}"].{_PROPERTIES[kind]}'
        rest = _REST[kind]
        curves = [channelbag.fcurves.new(data_path, index=axis, group_name=name) for axis in range(len(rest))]
        loop = loops.get((bone, kind))
        if loop is None:
            _write_curves(curves, start, rest[None, :], True)
            continue

        tracks[kind].write(curves, loop)
        if loop[1] > 1:
            for curve in curves:
                curve.modifiers.new('CYCLES')

    for name, neutral, _, _ in rig.surfaces:
        curves = [channelbag.fcurves.new(f'["{name}"]', index=axis, group_name='Surfaces') for axis in range(len(neutral))]
        _write_curves(curves, start, np.array([neutral], dtype=np.float32), True)

    return action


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


def create_actions(scene, rig, model_name, fps, events=True):
    """Create one Action per animation and return them."""
    loops = {(bone, kind): track for bone, kind, *track in scene.loops}
    channels_of = [{} for _ in scene.animations]
    for animation, bone, kind, *track in scene.channels.tolist():
        channels_of[animation][bone, kind] = track

    # Blender keeps the curves of a bone together, so have the channels in that order as well.
    animated = sorted(set(loops).union(*channels_of))
    if not animated and not rig.surfaces:
        return []

    tracks_of = [[] for _ in scene.keyframes]
    for channels in (loops, *channels_of):
        for (_, kind), track in channels.items():
            tracks_of[kind].append(track)

    tracks = [_Tracks(kind, keyframes, tracks_of[kind], fps) for kind, keyframes in enumerate(scene.keyframes)]

    # models have hundreds of animations with over a thousand curves each. Copying an Action is
    # far quicker than creating its curves, and most of them remain in the rest pose. They have
    # to be there, otherwise these channels would keep whatever value the previously active
    # Action left behind.
    rest_action = _create_rest_action(rig, model_name, animated, tracks, loops)

    actions = []
    for index, (animation, channels) in enumerate(zip(scene.animations, channels_of)):
        if not animation.moves_bones and not any(keyframes[index] for _, _, keyframes, _ in rig.surfaces):
            continue

        action = rest_action.copy()
        action.name = animation.name if animation.is_renamed else f'{model_name}_{animation.name}' + (f'_{animation.variation}' if animation.variation else '')
        action.use_fake_user = True
        if animation.id is not None:
            action['wow_animation_id'] = animation.id
            action['wow_variation'] = animation.variation

        info = animation.info
        for key, name in _ACTION_PROPERTIES.items():
            if key in info:
                action[name] = float(info[key])

        if events:
            _add_events(action, info.get('events', ()), rig, fps)

        curves = iter(action.layers[0].strips[0].channelbag(action.slots[0]).fcurves)

        last_frame = info['duration'] * fps
        for key in animated:
            _, kind = key
            channel_curves = list(islice(curves, TRACK_WIDTHS[kind]))
            if key in channels:
                last_frame = max(last_frame, tracks[kind].write(channel_curves, channels[key]))

        for _, neutral, keyframes, is_step in rig.surfaces:
            surface_curves = list(islice(curves, len(neutral)))
            if keyframes[index]:
                times, values = keyframes[index]
                _write_curves(surface_curves, np.array(times, dtype=np.float32) * fps, np.array(values, dtype=np.float32), is_step)

        # the length is in whole milliseconds, so it is often just short of a frame. The glTF exporter of
        # Blender would leave out that frame.
        action.use_frame_range = True
        action.frame_start = 0
        action.frame_end = max(round(last_frame), 1)
        actions.append(action)

    bpy.data.actions.remove(rest_action)
    return actions


def default_action(actions):
    """Prefer Stand, which is animation 0."""
    for action in actions:
        if action.get('wow_animation_id') == 0 and action.get('wow_variation') == 0:
            return action

    return actions[0] if actions else None
