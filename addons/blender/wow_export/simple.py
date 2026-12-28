# SPDX-FileCopyrightText: 2026 Tzeentchnet
# SPDX-License-Identifier: GPL-2.0-or-later
"""Surfaces which other software understands, each with a single texture and UV map.

What they can not have is left out, see ImportSettings.simple_materials. SimpleMaterials.js of
wow.export does the same for glTF files.
"""

from dataclasses import replace
from math import prod

import numpy as np

from .materials import M2_FLAG_TWO_SIDED, Blend, M2Surface, Track, WMOSurface, is_building_opaque, m2_shader_names

# those after these add light to what is behind them, or multiply it.
_LAST_SOLID_M2_BLEND = 2
_EFFECT_BLENDS = {Blend.ADD, Blend.MOD, Blend.MOD2X, Blend.NO_ALPHA_ADD, Blend.BLEND_ADD}

# a shader with one texture, either with or without its alpha.
_ALPHA_SHADER, _OPAQUE_SHADER = 0x10, 0

LAYERS = 4

# pixel shaders of buildings with reflections or glows, see create_wmo_material().
_SHADERS_WITH_EXTRAS = {3, 5, 7, 9, 11, 13}


def is_model_effect(blend):
    return blend > _LAST_SOLID_M2_BLEND


def is_building_effect(shader, blend):
    return blend in _EFFECT_BLENDS and not is_building_opaque(shader)


def has_extras(shader):
    return shader in _SHADERS_WITH_EXTRAS


def still_opacity(tracks):
    """How visible a surface is without animations. Those which pulse are as visible as they get."""
    return prod(max(track.values, default=track.value) for track in tracks)


def simplify_model_surface(surface):
    """The first texture of a surface which is not a reflection, as it looks without animations."""
    pixel, vertex = m2_shader_names(surface.shader, surface.texture_count)
    slots = [slot for slot in vertex.split('_') if slot != 'EdgeFade'][:len(surface.textures)]
    index = next((index for index, slot in enumerate(slots) if slot != 'Env'), 0)
    has_alpha = pixel.startswith(('Mod', 'Guild')) and pixel != 'Guild_Opaque'

    # anything can be faded in the game, but elsewhere only what is transparent.
    opacity, blend = still_opacity(surface.opacity), surface.blend if has_alpha else Blend.OPAQUE
    if blend == Blend.ALPHA_KEY:
        opacity = 1.0
    elif opacity < 1.0:
        blend = Blend.ALPHA

    return M2Surface(
        textures=surface.textures[index:index + 1], blend=blend, flags=surface.flags & M2_FLAG_TWO_SIDED,
        shader=_ALPHA_SHADER if has_alpha else _OPAQUE_SHADER,
        tint=surface.tint and Track(surface.tint.value),
        opacity=[Track(opacity)] if opacity < 1.0 else [])


def is_model_surface_animated(surface):
    tracks = [surface.tint, surface.glow, *surface.opacity, *surface.fades]
    moves = any(
        len(times) > 1 for transform in surface.transforms if transform
        for track in transform.values() if track for times in track.get('timestamps') or ())
    return moves or any(track and (track.source or len(track.times) > 1) for track in tracks)


def simplify_building_surface(surface):
    return WMOSurface(blend=Blend.OPAQUE if is_building_opaque(surface.shader) else surface.blend)


def split_layers(triangles, weights):
    """Split triangles by which layer covers most of them, weights has that of each layer for all vertices."""
    strongest = weights[triangles].sum(axis=1).argmax(axis=1)
    return [(layer, triangles[strongest == layer]) for layer in range(weights.shape[1]) if np.any(strongest == layer)]


class LayeredVertices:
    """Copies of the vertices of surfaces which use another UV map than the first."""

    def __init__(self, obj):
        self.obj = obj
        self.count = len(obj.positions)
        self.sources = []
        self.uvs = []

    def use_layer(self, triangles, layer):
        """Get triangles which have the UV map of a layer as their first."""
        if layer == 0:
            return triangles

        used, corners = np.unique(triangles, return_inverse=True)
        first = self.count
        self.count += len(used)
        self.sources.append(used)
        self.uvs.append(self.obj.uvs[layer][used])
        return (corners.reshape(-1, 3) + first).astype(triangles.dtype)

    def apply(self, **changes):
        """The model with a single UV map, and further changes such as other groups."""
        obj = self.obj
        if not self.sources:
            return replace(obj, uvs=obj.uvs[:1], **changes)

        rows = np.concatenate([np.arange(len(obj.positions)), *self.sources])
        return replace(
            obj, positions=obj.positions[rows], normals=None if obj.normals is None else obj.normals[rows],
            uvs=[np.concatenate([obj.uvs[0], *self.uvs])], **changes)


def layer_weights(colors, has_layer):
    """How much each vertex has of each layer, see create_wmo_blend_material()."""
    weights = np.empty((len(colors), LAYERS), dtype=np.float32)
    weights[:, :3] = colors[:, :3]
    weights[:, 3] = np.clip(1.0 - colors[:, :3].sum(axis=1), 0.0, 1.0)
    weights[:, ~np.array(has_layer)] = -1.0
    return weights
