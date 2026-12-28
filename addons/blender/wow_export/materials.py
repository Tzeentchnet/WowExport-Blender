# SPDX-FileCopyrightText: 2026 Tzeentchnet
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Contains code based on wow.export by Kruithne and Marlamin (MIT License), see NOTICE.txt.
"""Shader node materials for M2, WMO, terrain and liquid surfaces.

The combiners mirror m2_material.inc.glsl and wmo_material.inc.glsl in
src/shaders so that materials match what the wow.export model viewer shows.
"""

import os
from math import atan2, tau
from dataclasses import dataclass, field
from enum import IntEnum

import bpy
import numpy as np

from . import compat
from .nodes import NodeBuilder


class Blend(IntEnum):
    OPAQUE = 0
    ALPHA_KEY = 1
    ALPHA = 2
    ADD = 3
    MOD = 4
    MOD2X = 5
    NO_ALPHA_ADD = 10
    BLEND_ADD = 13


# M2 files number their blend modes differently to WMOs.
M2_BLEND = (Blend.OPAQUE, Blend.ALPHA_KEY, Blend.ALPHA, Blend.NO_ALPHA_ADD, Blend.ADD, Blend.MOD, Blend.MOD2X, Blend.BLEND_ADD)

M2_FLAG_UNLIT = 0x1
M2_FLAG_TWO_SIDED = 0x4

# (pixel shader, vertex shader), matches SHADER_ARRAY in src/js/3D/ShaderMapper.js
_M2_SHADERS = (
    ('Opaque_Mod2xNA_Alpha', 'T1_Env'),
    ('Opaque_AddAlpha', 'T1_Env'),
    ('Opaque_AddAlpha_Alpha', 'T1_Env'),
    ('Opaque_Mod2xNA_Alpha_Add', 'T1_Env_T1'),
    ('Mod_AddAlpha', 'T1_Env'),
    ('Opaque_AddAlpha', 'T1_T1'),
    ('Mod_AddAlpha', 'T1_T1'),
    ('Mod_AddAlpha_Alpha', 'T1_Env'),
    ('Opaque_Alpha_Alpha', 'T1_Env'),
    ('Opaque_Mod2xNA_Alpha_3s', 'T1_Env_T1'),
    ('Opaque_AddAlpha_Wgt', 'T1_T1'),
    ('Mod_Add_Alpha', 'T1_Env'),
    ('Opaque_ModNA_Alpha', 'T1_Env'),
    ('Mod_AddAlpha_Wgt', 'T1_Env'),
    ('Mod_AddAlpha_Wgt', 'T1_T1'),
    ('Opaque_AddAlpha_Wgt', 'T1_T2'),
    ('Opaque_Mod_Add_Wgt', 'T1_Env'),
    ('Opaque_Mod2xNA_Alpha_UnshAlpha', 'T1_Env_T1'),
    ('Mod_Dual_Crossfade', 'T1_T1_T1'),
    ('Mod', 'EdgeFade_T1'),  # Depth
    ('Opaque_Mod2xNA_Alpha_Alpha', 'T1_T1_T1'),
    ('Mod_Mod', 'EdgeFade_T1_T2'),
    ('Mod_Masked_Dual_Crossfade', 'T1_T1_T1_T2'),
    ('Opaque_Alpha', 'T1_T1'),
    ('Opaque_Mod2xNA_Alpha_UnshAlpha', 'T1_Env_T2'),
    ('Mod', 'EdgeFade_Env'),  # Depth
    ('Guild', 'T1_T2_T1'),
    ('Guild_NoBorder', 'T1_T2'),
    ('Guild_Opaque', 'T1_T2_T1'),
    ('Mod', 'T1_T1'),  # Illum
    ('Mod_Mod_Mod_Const', 'T1_T2_T3'),
    ('Mod_Mod_Mod_Const', 'T1_T2_T3'),
    ('Opaque', 'T1'),
    ('Mod_Mod2x', 'EdgeFade_T1_T2'),
    ('Mod', 'EdgeFade_T1'),
    ('Mod_Mod', 'EdgeFade_T1_T2'),  # Depth
)


def m2_shader_names(shader_id, texture_count):
    """Port of getPixelShader/getVertexShader in src/js/3D/ShaderMapper.js."""
    if shader_id & 0x8000:
        index = shader_id & 0x7FFF
        return _M2_SHADERS[index] if index < len(_M2_SHADERS) else ('Mod', 'T1')

    if texture_count <= 1:
        pixel = 'Mod' if shader_id & 0x70 else 'Opaque'
        vertex = 'Env' if shader_id & 0x80 else 'T2' if shader_id & 0x4000 else 'T1'
        return pixel, vertex

    if shader_id & 0x70:
        pixel = {3: 'Mod_Add', 4: 'Mod_Mod2x', 6: 'Mod_Mod2xNA', 7: 'Mod_AddNA'}.get(shader_id & 7, 'Mod_Mod')
    else:
        pixel = {
            0: 'Opaque_Opaque', 3: 'Opaque_AddAlpha', 4: 'Opaque_Mod2x', 6: 'Opaque_Mod2xNA', 7: 'Opaque_AddAlpha',
        }.get(shader_id & 7, 'Opaque_Mod')

    if shader_id & 0x80:
        vertex = 'Env_Env' if shader_id & 0x8 else 'Env_T1'
    elif shader_id & 0x8:
        vertex = 'T1_Env'
    else:
        vertex = 'T1_T2' if shader_id & 0x4000 else 'T1_T1'

    return pixel, vertex


@dataclass(frozen=True)
class Track:
    """The opacity (a number) or tint (three numbers) of a surface, which can change over time."""
    value: float | tuple
    times: tuple = ()  # in milliseconds, for those which loop on their own
    values: tuple = ()
    step: bool = False
    source: tuple = ()  # (object, name of its property) for those which are part of Actions


@dataclass
class M2Surface:
    """A texture unit resolved to actual images and render state."""
    textures: list  # bpy images, None where a texture is missing
    blend: int = 0
    flags: int = 0
    shader: int = 0
    texture_count: int = 1
    transforms: list = field(default_factory=list)
    tint: Track | None = None
    opacity: list = field(default_factory=list)  # Tracks, multiplied with each other
    glow: Track | None = None  # strength of the texture which some shaders add on top
    fades: list = field(default_factory=list)  # how much of the second and third texture replaces the first, None for all of it
    layers: list = field(default_factory=list)  # further surfaces, drawn on top of this one


# ---------------------------------------------------------------------------
# surface output


def _new_material(name):
    material = bpy.data.materials.new(name)
    return material, NodeBuilder(material.node_tree)


def _principled(b, color, alpha=None, emission=None):
    node = b.new('ShaderNodeBsdfPrincipled')
    node.inputs['Specular IOR Level'].default_value = 0.0
    b.set(node.inputs['Base Color'], color)
    b.set(node.inputs['Alpha'], alpha)
    if emission is not None:
        b.set(node.inputs['Emission Color'], emission)
        node.inputs['Emission Strength'].default_value = 1.0

    return node.outputs[0]


def _emission(b, color, strength=1.0):
    node = b.new('ShaderNodeEmission')
    b.set(node.inputs['Color'], color)
    b.set(node.inputs['Strength'], strength)
    return node.outputs[0]


def _transparent(b, color=(1.0, 1.0, 1.0)):
    node = b.new('ShaderNodeBsdfTransparent')
    b.set(node.inputs['Color'], color)
    return node.outputs[0]


def _shader_pair(b, kind, first, second, factor=None):
    node = b.new(kind)
    if factor is not None:
        b.set(node.inputs[0], factor)
        first_input = 1
    else:
        first_input = 0

    b.set(node.inputs[first_input], first)
    b.set(node.inputs[first_input + 1], second)
    return node.outputs[0]


@dataclass
class _Layer:
    """What a shader of the game outputs, before it is blended with what is behind it."""
    color: object
    alpha: object = None  # None for shaders which do not output any
    extra: object = None  # light added on top of the lit colour, from environment maps and glows
    blend: Blend = Blend.OPAQUE
    unlit: bool = False
    key_threshold: float = 0.5
    opacity: object = None  # applies to all blend modes, None if the surface is never faded


_ADDITIVE = {Blend.ADD, Blend.NO_ALPHA_ADD, Blend.BLEND_ADD}
_MULTIPLIED = {Blend.MOD, Blend.MOD2X}


_ALPHA_KEY_NODE = 'Alpha Key'


def is_cut_out(material):
    """Whether parts of a material are cut out of its texture."""
    return _ALPHA_KEY_NODE in material.node_tree.nodes


def _layer_alpha(b, layer):
    """Opacity of a layer as a whole, or None if it is solid."""
    alpha = layer.alpha
    if layer.blend == Blend.OPAQUE:
        alpha = None
    elif layer.blend == Blend.ALPHA_KEY and alpha is not None:
        alpha = b.math('GREATER_THAN', alpha, layer.key_threshold)
        alpha.node.name = alpha.node.label = _ALPHA_KEY_NODE

    if layer.opacity is not None:
        alpha = layer.opacity if alpha is None else b.mul(alpha, layer.opacity)

    return alpha


def _additive_light(b, layer, alpha):
    """Light of an additive layer. Returns (shader, how much of what is behind remains)."""
    color = layer.color if layer.extra is None else b.vector('ADD', layer.color, layer.extra)
    full = 1.0 if layer.opacity is None else layer.opacity
    strength = full if layer.blend == Blend.NO_ALPHA_ADD or alpha is None else alpha
    remains = 1.0
    if layer.blend == Blend.BLEND_ADD:
        # source is premultiplied: result = source + destination * (1 - alpha)
        strength = full
        if alpha is not None:
            remains = b.invert(alpha)

    return _emission(b, color, strength), remains


def _emission_with_extra(b, layer):
    shader = _emission(b, layer.color)
    if layer.extra is not None:
        shader = _shader_pair(b, 'ShaderNodeAddShader', shader, _emission(b, layer.extra))

    return shader


def _add_layer(b, shader, layer):
    """Draw another layer on top of a surface."""
    alpha = _layer_alpha(b, layer)
    if layer.blend in _ADDITIVE:
        light, remains = _additive_light(b, layer, alpha)
        if remains != 1.0:
            shader = _shader_pair(b, 'ShaderNodeMixShader', _emission(b, (0.0, 0.0, 0.0)), shader, remains)

        return _shader_pair(b, 'ShaderNodeAddShader', shader, light)

    if layer.blend in _MULTIPLIED:
        # the light of a shader can not be multiplied. This is only used by a handful of models.
        return shader

    top = _emission_with_extra(b, layer) if layer.unlit else _principled(b, layer.color, None, layer.extra)
    return top if alpha is None else _shader_pair(b, 'ShaderNodeMixShader', shader, top, alpha)


def _finish(material, b, layer, settings, layers=()):
    """Attach the output for the blend mode of a layer, with others drawn on top of it."""
    if not settings.use_alpha:
        layer.blend, layer.alpha, layer.opacity = Blend.OPAQUE, None, None

    blend = layer.blend
    alpha = _layer_alpha(b, layer)

    if settings.emissive_materials and blend in _ADDITIVE:
        light, remains = _additive_light(b, layer, alpha)
        behind = (1.0, 1.0, 1.0) if remains == 1.0 else b.scale((1.0, 1.0, 1.0), remains)
        shader = _shader_pair(b, 'ShaderNodeAddShader', _transparent(b, behind), light)
    elif settings.emissive_materials and blend in _MULTIPLIED:
        # these multiply whatever is behind them.
        tint = b.scale(layer.color, 2.0) if blend == Blend.MOD2X else layer.color
        if layer.opacity is not None:
            tint = b.mix((1.0, 1.0, 1.0), tint, layer.opacity)

        shader = _transparent(b, tint)
    elif settings.emissive_materials and layer.unlit:
        shader = _emission_with_extra(b, layer)
        if alpha is not None:
            shader = _shader_pair(b, 'ShaderNodeMixShader', _transparent(b), shader, alpha)
    else:
        shader = _principled(b, layer.color, alpha, layer.extra)

    # other software needs a single Principled BSDF.
    if settings.emissive_materials and settings.use_alpha:
        for top in layers:
            shader = _add_layer(b, shader, top)

    output = b.new('ShaderNodeOutputMaterial')
    b.set(output.inputs['Surface'], shader)

    material.surface_render_method = 'BLENDED' if blend not in {Blend.OPAQUE, Blend.ALPHA_KEY} else 'DITHERED'
    b.layout()
    return material


# ---------------------------------------------------------------------------
# texture sampling


def _sample(b, image, vector=None, extension='REPEAT', interpolation='Linear'):
    node = b.new('ShaderNodeTexImage', image=image, extension=extension, interpolation=interpolation)
    b.set(node.inputs['Vector'], vector)
    return node.outputs['Color'], node.outputs['Alpha']


def _environment_uv(b):
    """Sphere map coordinates, equivalent to calc_env_coord() in m2_texcoords.inc.glsl."""
    normal = b.new('ShaderNodeNewGeometry').outputs['Normal']
    transform = b.new('ShaderNodeVectorTransform', vector_type='NORMAL', convert_from='WORLD', convert_to='CAMERA')
    b.set(transform.inputs['Vector'], normal)  # not the first input since 5.3
    return b.vector('ADD', b.scale(transform.outputs[0], 0.5), (0.5, 0.5, 0.0))


def _edge_fade(b):
    geometry = b.new('ShaderNodeNewGeometry')
    facing = b.vector('DOT_PRODUCT', geometry.outputs['Normal'], geometry.outputs['Incoming'])
    return b.mul(facing, facing)


def _track_keys(track):
    """First populated timeline of an M2Track: (times in ms, values)."""
    if track:
        for times, values in zip(track.get('timestamps') or (), track.get('values') or ()):
            if times and len(times) == len(values):
                return times, values

    return (), ()


def _uv_animation(transform):
    """Reduce a texture transform to {(input, axis): (times, values)} for a Mapping node.

    V runs downwards in WoW, so translation and rotation change sign.
    """
    curves = {}
    times, values = _track_keys(transform.get('translation'))
    if times:
        curves['Location', 0] = times, [v[0] + 0.5 for v in values]
        curves['Location', 1] = times, [-v[1] + 0.5 for v in values]

    times, values = _track_keys(transform.get('rotation'))
    if times:
        angles = []
        for x, y, z, w in values:
            angle = -2.0 * atan2(z, w)
            if angles:
                # keep turning the same way instead of jumping back at +-180 degrees.
                angle += round((angles[-1] - angle) / tau) * tau
            angles.append(angle)
        curves['Rotation', 2] = times, angles

    times, values = _track_keys(transform.get('scaling'))
    if times:
        curves['Scale', 0] = times, [v[0] for v in values]
        curves['Scale', 1] = times, [v[1] for v in values]

    return curves


def _is_moving(times, values):
    return len(times) > 1 and max(values) - min(values) >= 1e-6


def _is_steady(times, values):
    """Whether values change at a constant rate, so that only the first and last key matter."""
    duration, change = times[-1] - times[0], values[-1] - values[0]
    if duration <= 0:
        return False

    return all(
        abs(values[0] + change * (time - times[0]) / duration - value) <= abs(change) * 1e-3
        for time, value in zip(times, values)
    )


def _steady_value(b, seconds, times, values):
    """Loop from the first to the last value, without the need for keyframes."""
    start, duration = times[0] / 1000.0, (times[-1] - times[0]) / 1000.0
    elapsed = b.sub(seconds, start) if start else seconds
    progress = b.math('FRACT', b.math('DIVIDE', elapsed, duration))
    return b.add(b.mul(progress, values[-1] - values[0]), values[0])


def _animated_uv(b, uv, transform, fps):
    """Apply a texture transform; anything that moves is looped.

    Movement at a constant rate follows the scene time where materials have access to it,
    everything else gets keyframes.
    """
    curves = _uv_animation(transform)
    if not curves:
        return uv

    # rotation and scale pivot around the centre of the texture.
    centred = b.vector('SUBTRACT', uv, (0.5, 0.5, 0.0))
    mapping = b.new('ShaderNodeMapping')
    mapping.inputs['Location'].default_value = (0.5, 0.5, 0.0)
    b.set(mapping.inputs['Vector'], centred)

    moving = {}
    for (name, axis), (times, values) in curves.items():
        mapping.inputs[name].default_value[axis] = values[0]
        if _is_moving(times, values):
            moving.setdefault(name, {})[axis] = times, values

    seconds = None
    for name, axes in moving.items():
        socket = mapping.inputs[name]

        # keyframes have no effect on a linked input, so its axes have to use the same method.
        if compat.SHADER_TIME_NODE and all(_is_steady(*keys) for keys in axes.values()):
            if seconds is None:
                seconds = b.new('GeometryNodeInputSceneTime').outputs['Seconds']

            combine = b.new('ShaderNodeCombineXYZ')
            for axis, value in enumerate(socket.default_value):
                b.set(combine.inputs[axis], _steady_value(b, seconds, *axes[axis]) if axis in axes else value)

            b.set(socket, combine.outputs[0])
            continue

        for axis, (times, values) in axes.items():
            _keyframe_socket(b, socket, axis, times, values, fps)

    return mapping.outputs['Vector']


def _keyframe_socket(b, socket, axis, times, values, fps, step=False):
    """Loop keyframes, axis is -1 for a socket with a single value."""
    socket.keyframe_insert('default_value', index=axis, frame=0)
    curve = _socket_curve(b.tree, socket, axis)
    points = curve.keyframe_points
    points.clear()
    points.add(len(times))
    for point, time, value in zip(points, times, values):
        point.co = (time / 1000.0 * fps, value)
        point.interpolation = 'CONSTANT' if step else 'LINEAR'

    curve.modifiers.new('CYCLES')
    curve.update()


def _socket_curve(tree, socket, axis):
    path = socket.path_from_id('default_value')
    animation = tree.animation_data
    channelbag = animation.action.layers[0].strips[0].channelbag(animation.action_slot)
    return channelbag.fcurves.find(path, index=max(axis, 0))


def linear_color(color):
    """The game applies colors to textures as they are stored, but in Blender both are linear."""
    return tuple(value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4 for value in color)


def linear_colors(colors):
    """linear_color() for an array of them."""
    return np.where(colors <= 0.04045, colors / 12.92, ((colors + 0.055) / 1.055) ** 2.4).astype(np.float32)


def _follow_track(b, track, fps):
    """The value of a track, or a node of which the value follows it."""
    if not track.source and len(track.times) < 2:
        return track.value

    is_tint = isinstance(track.value, tuple)
    node = b.new('ShaderNodeRGB' if is_tint else 'ShaderNodeValue', label='Tint' if is_tint else 'Opacity')
    socket = node.outputs[0]
    socket.default_value = (*track.value, 1.0) if is_tint else track.value

    for axis in range(3) if is_tint else (-1,):
        if track.source:
            _drive_socket(socket, axis, *track.source)
        else:
            values = [value[axis] for value in track.values] if is_tint else track.values
            _keyframe_socket(b, socket, axis, track.times, values, fps, track.step)

    return socket


def _drive_socket(socket, axis, obj, name):
    driver = socket.driver_add('default_value', axis).driver
    driver.type = 'AVERAGE'  # an expression would need permission to run scripts
    variable = driver.variables.new()
    variable.targets[0].id = obj
    variable.targets[0].data_path = f'["{name}"]' if axis < 0 else f'["{name}"][{axis}]'


# ---------------------------------------------------------------------------
# M2


def _crossfade(b, samples, fades):
    """Fade from the first texture to each of the others."""
    color, alpha = samples[0]
    for (next_color, next_alpha), amount in zip(samples[1:], fades):
        color = b.mix(color, next_color, amount)
        alpha = b.add(b.mul(alpha, b.invert(amount)), b.mul(next_alpha, amount))

    return color, alpha


def _m2_combine(b, shader, t, glow=1.0, fades=()):
    """Return (colour, alpha or None, additive light or None)."""
    c1, a1 = t[0]
    if len(t) > 1:
        c2, a2 = t[1]
    if len(t) > 2:
        c3, a3 = t[2]

    def lit2x():
        return b.scale(b.modulate(c1, c2), 2.0)

    def faded(alpha):
        return alpha if glow == 1.0 else b.mul(alpha, glow)

    match shader:
        case 'Opaque_Mod':
            return b.modulate(c1, c2), a2, None
        case 'Opaque_Mod2x':
            return lit2x(), b.mul(a2, 2.0), None
        case 'Opaque_Mod2xNA':
            return lit2x(), None, None
        case 'Opaque_Opaque':
            return b.modulate(c1, c2), None, None
        case 'Mod_Mod':
            return b.modulate(c1, c2), b.mul(a1, a2), None
        case 'Mod_Mod2x':
            return lit2x(), b.mul(b.mul(a1, a2), 2.0), None
        case 'Mod_Add':
            return c1, b.add(a1, a2), c2
        case 'Mod_Mod2xNA':
            return lit2x(), a1, None
        case 'Mod_AddNA':
            return c1, a1, c2
        case 'Opaque_Mod2xNA_Alpha':
            return b.mix(lit2x(), c1, a1), None, None
        case 'Opaque_AddAlpha' | 'Opaque_AddAlpha_Wgt':
            return c1, None, b.scale(c2, faded(a2))
        case 'Opaque_AddAlpha_Alpha':
            return c1, None, b.scale(c2, b.mul(a2, b.invert(a1)))
        case 'Opaque_Mod2xNA_Alpha_Add':
            return b.mix(lit2x(), c1, a1), None, b.scale(c3, faded(a3))
        case 'Mod_AddAlpha' | 'Mod_AddAlpha_Wgt':
            return c1, a1, b.scale(c2, faded(a2))
        case 'Mod_AddAlpha_Alpha':
            luminance = b.vector('DOT_PRODUCT', c2, (0.3, 0.59, 0.11))
            return c1, b.add(a1, b.mul(a2, luminance)), b.scale(c2, b.mul(a2, b.invert(a1)))
        case 'Opaque_Alpha_Alpha':
            return b.mix(b.mix(c1, c2, a2), c1, a1), None, None
        case 'Opaque_Mod2xNA_Alpha_3s':
            return b.mix(lit2x(), c3, a3), None, None
        case 'Mod_Add_Alpha':
            return c1, b.add(a1, a2), b.scale(c2, b.invert(a1))
        case 'Opaque_ModNA_Alpha':
            return b.mix(b.modulate(c1, c2), c1, a1), None, None
        case 'Opaque_Mod_Add_Wgt':
            return b.mix(c1, c2, a2), None, b.scale(c1, a1)
        case 'Opaque_Mod2xNA_Alpha_UnshAlpha':
            amount = faded(a3)
            return b.scale(b.mix(lit2x(), c1, a1), b.invert(amount)), None, b.scale(c3, amount)
        case 'Opaque_Mod2xNA_Alpha_Alpha':
            return b.mix(b.mix(lit2x(), c3, a3), c1, a1), None, None
        case 'Opaque_Alpha':
            return b.mix(c1, c2, a2), None, None
        case 'Guild' | 'Guild_Opaque':
            color = b.mix(b.modulate(c1, b.mix((1.0, 1.0, 1.0), c2, a2)), c3, a3)
            return color, a1 if shader == 'Guild' else None, None
        case 'Guild_NoBorder':
            return b.modulate(c1, b.mix((1.0, 1.0, 1.0), c2, a2)), a1, None
        case 'Mod_Mod_Mod_Const':
            return b.modulate(b.modulate(c1, c2), c3), b.mul(b.mul(a1, a2), a3), None
        case 'Mod_Dual_Crossfade':
            return *_crossfade(b, t, fades), None
        case 'Mod_Masked_Dual_Crossfade':
            color, alpha = _crossfade(b, t[:3], fades)
            return color, b.mul(alpha, t[3][1]), None
        case 'Mod':
            return c1, a1, None

    return c1, None, None


_THREE_TEXTURES = {
    'Opaque_Mod2xNA_Alpha_Add', 'Opaque_Mod2xNA_Alpha_3s', 'Opaque_Mod2xNA_Alpha_UnshAlpha',
    'Opaque_Mod2xNA_Alpha_Alpha', 'Guild', 'Guild_Opaque', 'Mod_Mod_Mod_Const', 'Mod_Dual_Crossfade',
}

_CROSSFADES = {'Mod_Dual_Crossfade', 'Mod_Masked_Dual_Crossfade'}


def weighted_texture(shader_id, texture_count):
    """The texture which a shader fades on its own, see SurfaceTracks.js."""
    return {
        'Opaque_Mod2xNA_Alpha_Add': 2, 'Opaque_Mod2xNA_Alpha_UnshAlpha': 2, 'Opaque_AddAlpha_Wgt': 1, 'Mod_AddAlpha_Wgt': 1,
    }.get(m2_shader_names(shader_id, texture_count)[0])


def is_crossfade(shader_id, texture_count):
    return m2_shader_names(shader_id, texture_count)[0] in _CROSSFADES


def _textures_used(shader):
    if shader == 'Mod_Masked_Dual_Crossfade':
        return 4

    if shader in _THREE_TEXTURES:
        return 3

    return 1 if shader in {'Opaque', 'Mod'} else 2


def _m2_layer(b, surface, settings, fps):
    pixel, vertex = m2_shader_names(surface.shader, surface.texture_count)

    if pixel in _CROSSFADES and not surface.fades:
        # exported by an earlier version, without the strength of each texture.
        pixel = 'Mod'

    needed = _textures_used(pixel)
    if any(image is None for image in surface.textures[:needed]) or len(surface.textures) < needed:
        # a layer was not exported; the first texture alone is the closest match.
        pixel = 'Mod' if pixel.startswith(('Mod', 'Guild')) and pixel != 'Guild_Opaque' else 'Opaque'
        needed = 1

    glow, *fades = [1.0 if track is None else _follow_track(b, track, fps) for track in (surface.glow, *surface.fades)]

    slots = vertex.split('_')
    faded = slots[0] == 'EdgeFade'
    if faded:
        slots = slots[1:]

    coordinates = {}

    def coordinate(slot):
        if slot not in coordinates:
            if slot == 'Env':
                coordinates[slot] = _environment_uv(b)
            else:
                index = int(slot[1:]) - 1
                uv = b.new('ShaderNodeUVMap', uv_map='UVMap' if index == 0 else f'UV{index + 1}Map').outputs['UV']
                transform = surface.transforms[index] if index < len(surface.transforms) else None
                if transform and settings.uv_animations:
                    uv = _animated_uv(b, uv, transform, fps)

                coordinates[slot] = uv

        return coordinates[slot]

    samples = []
    for index in range(needed):
        image = surface.textures[index] if index < len(surface.textures) else None
        slot = slots[index] if index < len(slots) else 'T1'
        if image is None:
            samples.append(((1.0, 1.0, 1.0), 1.0))
        else:
            samples.append(_sample(b, image, coordinate(slot)))

    color, alpha, extra = _m2_combine(b, pixel, samples, glow, fades)
    if faded:
        alpha = _edge_fade(b) if alpha is None else b.mul(alpha, _edge_fade(b))

    if surface.tint:
        color = b.modulate(color, _follow_track(b, surface.tint, fps))

    opacity = None
    for track in surface.opacity:
        value = _follow_track(b, track, fps)
        opacity = value if opacity is None else b.mul(opacity, value)

    blend = M2_BLEND[surface.blend] if surface.blend < len(M2_BLEND) else Blend.OPAQUE
    return _Layer(color, alpha, extra, blend, bool(surface.flags & M2_FLAG_UNLIT), opacity=opacity)


def create_m2_material(name, surface, settings, fps):
    material, b = _new_material(name)
    material.use_backface_culling = not surface.flags & M2_FLAG_TWO_SIDED
    layers = [_m2_layer(b, unit, settings, fps) for unit in (surface, *surface.layers)]
    return _finish(material, b, layers[0], settings, layers[1:])


# ---------------------------------------------------------------------------
# textured (no metadata) and WMO


def create_textured_material(name, image, settings, blend=Blend.OPAQUE, extension='REPEAT', key_threshold=0.5):
    material, b = _new_material(name)
    if image is None:
        color, alpha = (0.8, 0.8, 0.8), None
    else:
        color, alpha = _sample(b, image, extension=extension)

    try:
        blend = Blend(blend)
    except ValueError:
        blend = Blend.ALPHA

    return _finish(material, b, _Layer(color, alpha, blend=blend, key_threshold=key_threshold), settings)


WMO_FLAG_UNLIT = 0x1
WMO_FLAG_NIGHT_GLOW = 0x10

# pixel shaders of WMOs which are opaque regardless of the blend mode, see wmo_material.inc.glsl.
_WMO_OPAQUE_SHADERS = {3, 4, 5, 12, 14}

# the one with four layers, see create_wmo_blend_material().
LAYERED_SHADER = 20
LAYER_SLOTS = ('texture2', 'texture3', 'color3', 'flags3')


def is_building_opaque(shader):
    return shader in _WMO_OPAQUE_SHADERS


NIGHT_GLOW = 'WoW Night Glow'
BAKED_LIGHT = 'WoW Baked Light'

# names of mesh attributes
GLOW_ATTRIBUTE = 'wmo_glow'
LIGHT_ATTRIBUTE = 'wmo_light'
BLEND_ATTRIBUTE = 'wmo_colors2'
SHADING_ATTRIBUTE = 'terrain_shading'


@dataclass(frozen=True)
class WMOSurface:
    shader: int = 0  # pixel shader
    blend: int = 0
    flags: int = 0
    night_color: int = 0  # 0xAARRGGBB
    has_second_uv: bool = False
    has_glow_strength: bool = False
    has_light: bool = False


def _shared_strength(b, name, label):
    """Strength of an effect, as a node group which is shared by everything in the file."""
    group = bpy.data.node_groups.get(name)
    if group is None:
        group = bpy.data.node_groups.new(name, 'ShaderNodeTree')
        group.interface.new_socket('Strength', in_out='OUTPUT', socket_type='NodeSocketFloat')
        inner = NodeBuilder(group)
        value = inner.new('ShaderNodeValue', label=label)
        value.outputs[0].default_value = 1.0
        inner.set(inner.new('NodeGroupOutput').inputs[0], value.outputs[0])
        inner.layout()

    return b.group(group).outputs[0]


def _night_glow(b):
    """Brightness of what only glows at night, such as windows."""
    return _shared_strength(b, NIGHT_GLOW, '1 at night, 0 during the day')


def _baked_light(b, color):
    """What a surface looks like in the light which is baked into its building, without any other.

    Rooms in the game have no other light, so in Blender they would be dark.
    """
    light = b.new('ShaderNodeAttribute', attribute_name=LIGHT_ATTRIBUTE).outputs['Color']
    return b.scale(b.modulate(color, light), _shared_strength(b, BAKED_LIGHT, '1 like in the game, 0 for only your own lights'))


def create_wmo_material(name, images, surface, settings):
    """images are the up to three textures, None for those which are missing."""
    material, b = _new_material(name)
    if images[0] is None:
        return _finish(material, b, _Layer((0.8, 0.8, 0.8)), settings)

    color, alpha = _sample(b, images[0])
    shader = surface.shader
    lights = []

    # reflections, which the alpha of the first texture is the mask of.
    reflection = images[2] if shader == 7 else images[1] if shader in {3, 5, 11} else None
    if reflection is not None:
        light = _sample(b, reflection, _environment_uv(b))[0]
        lights.append(b.scale(light if shader == 3 else b.modulate(color, light), alpha))

    glow = images[2] if shader == 11 else images[1] if shader in {9, 13} else None
    if glow is not None and surface.has_second_uv:
        uv = b.new('ShaderNodeUVMap', uv_map='UV2Map').outputs['UV']
        glow_color, amount = _sample(b, glow, uv)
        strength = b.new('ShaderNodeAttribute', attribute_name=GLOW_ATTRIBUTE).outputs['Fac'] if surface.has_glow_strength else 1.0

        if shader == 13:
            # the second texture is a layer of its own, which replaces the first.
            color = b.mix(b.scale(glow_color, b.invert(amount)), color, strength)
            strength = b.invert(strength) if surface.has_glow_strength else 0.0

        lights.append(b.scale(glow_color, b.mul(amount, strength)))

    night_color = [(surface.night_color >> shift & 0xFF) / 255 for shift in (16, 8, 0)]
    if surface.flags & WMO_FLAG_NIGHT_GLOW and any(night_color):
        lights.append(b.scale(b.modulate(color, linear_color(night_color)), _night_glow(b)))

    try:
        blend = Blend.OPAQUE if is_building_opaque(shader) else Blend(surface.blend)
    except ValueError:
        blend = Blend.ALPHA

    # surfaces which add light or are unlit already have their full brightness.
    is_unlit = bool(surface.flags & WMO_FLAG_UNLIT)
    if surface.has_light and not is_unlit and blend not in _ADDITIVE | _MULTIPLIED:
        if not lights:
            compat.exclude_from_lights(material)

        lights.append(_baked_light(b, color))

    extra = None
    for light in lights:
        extra = light if extra is None else b.vector('ADD', extra, light)

    layer = _Layer(color, alpha, extra, blend, is_unlit, key_threshold=0.904)
    return _finish(material, b, layer, settings)


def _height_blend_group(layers, name, minimum):
    """Node group that blends layers by weight * height, as terrain and WMO shader 20 do.

    Sockets are created per layer count, so a chunk only pays for the layers it has.
    """
    name = f'{name} ({layers})'
    group = bpy.data.node_groups.get(name)
    if group is not None:
        return group

    group = bpy.data.node_groups.new(name, 'ShaderNodeTree')
    b = NodeBuilder(group)

    for index in range(layers):
        group.interface.new_socket(f'color_{index}', in_out='INPUT', socket_type='NodeSocketColor')
        height = group.interface.new_socket(f'height_{index}', in_out='INPUT', socket_type='NodeSocketFloat')
        height.default_value = 1.0
        group.interface.new_socket(f'weight_{index}', in_out='INPUT', socket_type='NodeSocketFloat')

    group.interface.new_socket('color', in_out='OUTPUT', socket_type='NodeSocketColor')

    source = b.new('NodeGroupInput').outputs
    amounts = []
    for index in range(layers):
        height = source[f'height_{index}']
        if minimum:
            height = b.math('MAXIMUM', height, minimum)

        amounts.append(b.mul(source[f'weight_{index}'], height))

    highest = b.maximum(amounts)
    # amount * (1 - clamp(highest - amount))
    amounts = [b.mul(amount, b.invert(b.math('SUBTRACT', highest, amount, clamp=True))) for amount in amounts]
    total = b.math('MAXIMUM', b.total(amounts), 1e-6)

    result = None
    for index, amount in enumerate(amounts):
        layer = b.scale(source[f'color_{index}'], b.math('DIVIDE', amount, total))
        result = layer if result is None else b.vector('ADD', result, layer)

    output = b.new('NodeGroupOutput')
    b.set(output.inputs['color'], result)
    b.layout()
    return group


def create_wmo_blend_material(name, diffuse, heights, has_light, settings):
    """WMO pixel shader 20: four layers weighted by the second vertex colour."""
    material, b = _new_material(name)
    weights = b.new('ShaderNodeAttribute', attribute_name=BLEND_ATTRIBUTE)
    split = b.new('ShaderNodeSeparateColor')
    b.set(split.inputs[0], weights.outputs['Color'])

    channels = list(split.outputs[:3])
    channels.append(b.math('SUBTRACT', 1.0, b.total(channels), clamp=True))

    inputs = {}
    for index in range(4):
        uv = b.new('ShaderNodeUVMap', uv_map='UVMap' if index == 0 else f'UV{index + 1}Map').outputs['UV']
        inputs[f'weight_{index}'] = channels[index]

        if diffuse[index] is not None:
            inputs[f'color_{index}'], alpha = _sample(b, diffuse[index], uv)

        if heights[index] is not None:
            # heights are stored in the alpha channel, often of the diffuse itself.
            shared = heights[index] == diffuse[index]
            inputs[f'height_{index}'] = alpha if shared else _sample(b, heights[index], uv)[1]

    blend = b.group(_height_blend_group(4, 'WoW WMO Blend', 0.004), **inputs)
    color = b.mix(blend.outputs['color'], (0.0, 0.0, 0.0), weights.outputs['Alpha'])
    light = None
    if has_light:
        compat.exclude_from_lights(material)
        light = _baked_light(b, color)

    return _finish(material, b, _Layer(color, extra=light), settings)


# ---------------------------------------------------------------------------
# terrain and liquid


def create_terrain_material(name, alpha_maps, layers, has_shading, settings):
    """Blend terrain layers using exported alpha maps.

    layers is a list of (image, height image or None, layer metadata); alpha_maps
    each hold the weights of four layers, starting with layer 1. has_shading is whether
    the mesh has an attribute with the color of the terrain at each vertex.
    """
    material, b = _new_material(name)
    uv = b.new('ShaderNodeUVMap', uv_map='UVMap').outputs['UV']

    weights = [None]
    for image in alpha_maps:
        color, alpha = _sample(b, image, uv, extension='EXTEND', interpolation='Cubic')
        split = b.new('ShaderNodeSeparateColor')
        b.set(split.inputs[0], color)
        weights.extend((*split.outputs[:3], alpha))

    layers = layers[:min(8, len(weights))]
    painted = weights[1:len(layers)]
    weights[0] = b.math('SUBTRACT', 1.0, b.total(painted), clamp=True) if painted else 1.0

    inputs = {}
    for index, (image, height_image, info) in enumerate(layers):
        mapping = b.new('ShaderNodeMapping')
        repeat = 8.0 / (info.get('scale') or 1)
        mapping.inputs['Scale'].default_value = (repeat, repeat, repeat)
        b.set(mapping.inputs['Vector'], uv)
        vector = mapping.outputs['Vector']

        if image is not None:
            inputs[f'color_{index}'] = _sample(b, image, vector)[0]

        inputs[f'weight_{index}'] = weights[index]

        scale, offset = info.get('heightScale', 0.0), info.get('heightOffset', 1.0)
        if height_image is not None and scale:
            height = _sample(b, height_image, vector)[1]
            inputs[f'height_{index}'] = b.add(b.mul(height, scale), offset)
        else:
            inputs[f'height_{index}'] = scale + offset

    color = b.group(_height_blend_group(len(layers), 'WoW Terrain Blend', 0.0), **inputs).outputs['color']
    if has_shading:
        color = b.modulate(color, b.new('ShaderNodeAttribute', attribute_name=SHADING_ATTRIBUTE).outputs['Color'])

    return _finish(material, b, _Layer(color), settings)


# category: (colour, alpha, transmission, emission strength)
_LIQUIDS = {
    'water': ((0.1, 0.3, 0.6), 0.8, 1.0, 0.0),
    'ocean': ((0.1, 0.4, 0.7), 0.85, 1.0, 0.0),
    'magma': ((1.0, 0.3, 0.1), 0.9, 0.0, 0.5),
    'slime': ((0.3, 0.8, 0.2), 0.8, 0.0, 0.0),
}

# LiquidType IDs, for exports which do not include the category.
_LIQUID_CATEGORIES = {
    1: 'water', 2: 'ocean', 3: 'magma', 4: 'slime', 5: 'water', 6: 'ocean', 7: 'magma', 8: 'slime',
    13: 'water', 14: 'ocean', 15: 'magma', 17: 'water', 19: 'magma', 20: 'slime',
}


def liquid_material(liquid_type, category=None):
    name = f'Liquid_Type_{liquid_type}'
    material = bpy.data.materials.get(name)
    if material is not None:
        return material

    category = category or _LIQUID_CATEGORIES.get(liquid_type, 'water')
    color, alpha, transmission, emission = _LIQUIDS[category]
    material, b = _new_material(name)
    node = b.new('ShaderNodeBsdfPrincipled')
    b.set(node.inputs['Base Color'], color)
    b.set(node.inputs['Emission Color'], color)
    node.inputs['Emission Strength'].default_value = emission
    node.inputs['Alpha'].default_value = alpha
    node.inputs['Transmission Weight'].default_value = transmission
    node.inputs['Roughness'].default_value = 0.1
    # liquids are flat, without this Cycles refracts what is below as if they were solid.
    compat.set_thin_wall(node)

    output = b.new('ShaderNodeOutputMaterial')
    b.set(output.inputs['Surface'], node.outputs[0])
    material.surface_render_method = 'BLENDED'
    b.layout()
    return material


# ---------------------------------------------------------------------------
# images


def load_image(path, pack):
    """Load a texture from disk."""
    image = bpy.data.images.load(path, check_existing=True)
    return _prepare_image(image, pack)


def embedded_image(name, data):
    """Create an image straight from encoded bytes, without a temporary file."""
    extension = '.dds' if data[:4] == b'DDS ' else '.png'
    image = bpy.data.images.new(name + extension, 8, 8)
    image.pack(data=data, data_len=len(data))
    image.source = 'FILE'
    # only used if the texture is unpacked.
    image.filepath_raw = f'//textures/{name}{extension}'
    return _prepare_image(image, False)


def split_image(image, columns, indices):
    """Get squares of an image without colors, which are numbered from the top left to the bottom right."""
    size = image.size[0] // columns
    pixels = np.empty(len(image.pixels), dtype=np.float32)
    image.pixels.foreach_get(pixels)

    # Blender has the rows of images from the bottom to the top.
    pixels = pixels.reshape(columns, size, columns, size, 4)[::-1]
    result = {}
    for index in indices:
        square = bpy.data.images.new(f'{os.path.splitext(image.name)[0]}_{index}', size, size, alpha=True, is_data=True)
        square.alpha_mode = 'CHANNEL_PACKED'
        square.pixels.foreach_set(pixels[index // columns, :, index % columns].ravel())
        # there is no file for it.
        square.pack()
        result[index] = square

    return result


def _prepare_image(image, pack):
    # game textures keep unrelated data in alpha; straight alpha would blacken them.
    image.alpha_mode = 'CHANNEL_PACKED'
    if pack and not image.packed_file:
        image.pack()

    return image
