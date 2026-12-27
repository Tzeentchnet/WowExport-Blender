# SPDX-FileCopyrightText: 2026 Tzeentchnet
# SPDX-License-Identifier: GPL-2.0-or-later
"""Counts what a file has, for whoever exported it but may not be able to open it."""

import bpy
import numpy as np

from . import foliage, materials

_CORNERS = np.array([(x, y, z) for x in (0, 1) for y in (0, 1) for z in (0, 1)], dtype=np.float64)


class _Bounds:
    """The space that everything takes."""

    def __init__(self):
        self.low = np.full(3, np.inf)
        self.high = np.full(3, -np.inf)

    def add(self, positions, limits, matrix):
        """Add positions with their lowest and highest values, and the matrix of the object they belong to."""
        axes, offset = matrix[:3, :3].T, matrix[:3, 3]

        # on maps, most objects are not at the edge. It is quicker to look at the box around them first.
        box = (limits[0] + _CORNERS * (limits[1] - limits[0])) @ axes + offset
        if (box.min(axis=0) >= self.low).all() and (box.max(axis=0) <= self.high).all():
            return

        points = positions @ axes + offset
        self.low = np.minimum(self.low, points.min(axis=0))
        self.high = np.maximum(self.high, points.max(axis=0))


def _positions(mesh):
    positions = np.empty(len(mesh.vertices) * 3, dtype=np.float32)
    mesh.vertices.foreach_get('co', positions)
    positions = positions.reshape(-1, 3).astype(np.float64)
    return positions, (positions.min(axis=0), positions.max(axis=0))


def count(scene, depsgraph):
    """Numbers about everything that is visible, in the pose that models have at the moment.

    Plants on the ground are left out. There are far more of them than of anything else, and they are only
    placed while they are shown. Collision has a number of its own.
    """
    bounds = _Bounds()
    used, shared = set(), {}
    objects = triangles = collision_triangles = 0

    for obj in scene.objects:
        if obj.type != 'MESH' or foliage.is_foliage(obj):
            continue

        if obj.hide_render:
            collision_triangles += len(obj.data.polygons)
            continue

        # objects which are placed several times share their mesh.
        mesh = obj.evaluated_get(depsgraph).data if obj.modifiers else obj.data
        if not len(mesh.polygons):
            continue

        objects += 1
        triangles += len(mesh.polygons)
        used.update(slot.material.name for slot in obj.material_slots if slot.material)

        if obj.modifiers:
            positions = _positions(mesh)
        else:
            if mesh.name not in shared:
                shared[mesh.name] = _positions(mesh)

            positions = shared[mesh.name]

        bounds.add(*positions, np.array(obj.matrix_world, dtype=np.float64))

    return {
        'triangles': triangles,
        'objects': objects,
        'materials': len(used),
        'collision_triangles': collision_triangles,
        'bounds': {'min': bounds.low.tolist(), 'max': bounds.high.tolist()} if objects else None,
    }


def see_through():
    """Names of the materials which are not solid, by whether they are blended with what is behind them."""
    result = {'blended': [], 'cut_out': []}
    for material in bpy.data.materials:
        if material.users == 0:
            continue

        if material.surface_render_method == 'BLENDED':
            result['blended'].append(material.name)
        elif materials.is_cut_out(material):
            result['cut_out'].append(material.name)

    return result
