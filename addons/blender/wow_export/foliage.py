# SPDX-FileCopyrightText: 2026 Tzeentchnet
# SPDX-License-Identifier: GPL-2.0-or-later
"""Scatters grass and other small plants over terrain with geometry nodes."""

from zlib import crc32

import bpy
import numpy as np

from . import compat
from .files import mark_source
from .geometry import build_mesh
from .nodes import NodeBuilder

GROUP_NAME = 'WoW Foliage'
DENSITY_NODE = 'Density'
VIEWPORT_NODE = 'Viewport Amount'

_ATTRIBUTE = 'foliage_density'
_TILE_SIZE = 1600 / 3
_CELL_AREA = (_TILE_SIZE / 128) ** 2

# the game does not place anything on slopes steeper than this, nor more than this per cell.
_MIN_NORMAL_Z = 0.4
_MAX_DENSITY = 24

_INPUTS = (
    ('Model', 'NodeSocketObject', None),
    ('Follow Slope', 'NodeSocketBool', False),
    ('Scale Min', 'NodeSocketFloat', 1.0),
    ('Scale Max', 'NodeSocketFloat', 1.0),
    ('Rotation Min', 'NodeSocketFloat', 0.0),
    ('Rotation Max', 'NodeSocketFloat', 0.0),
    ('Seed', 'NodeSocketInt', 0),
)


def _terrain_cells(tile, space):
    """Vertex positions, triangles, and for each triangle the detail cell of the tile it is in."""
    mesh = tile.data
    positions = np.empty(len(mesh.vertices) * 3, dtype=np.float32)
    mesh.attributes['position'].data.foreach_get('vector', positions)
    positions = positions.reshape(-1, 3)
    triangles = np.empty(len(mesh.loops), dtype=np.int32)
    mesh.attributes['.corner_vert'].data.foreach_get('value', triangles)
    triangles = triangles.reshape(-1, 3)

    # tiles are where they are on the map, and no triangle spans several cells. Vertex indexes
    # do not tell the cell, as those which are only used by holes in the terrain are missing.
    centers = space.to_map(positions)[triangles, :2].mean(axis=1, dtype=np.float64) / _TILE_SIZE
    column, row = ((centers - np.floor(centers)) * 128).astype(np.int64).T
    column = 127 - column
    cells = (row // 8 * 16 + column // 8) * 64 + row % 8 * 8 + column % 8

    return positions, triangles, cells


def scatter(tile, info, load_source, collection, space):
    """Create an object for each plant, with the parts of the terrain which it grows on.

    info is the exported metadata and load_source turns the path of a model into an object, or
    None if it is not available. The terrain and models have already been converted to space.
    """
    positions, triangles, cells = _terrain_cells(tile, space)
    effect_of = np.array(info['cells'], dtype=np.int64)[cells]

    plants, sources = {}, {}
    for effect_id, effect in info['effects'].items():
        doodads = effect['doodads']
        total = sum(doodad['weight'] for doodad in doodads)
        if not total:
            continue

        amount = min(effect['density'], _MAX_DENSITY) / (_CELL_AREA * space.scale ** 2)
        for doodad in doodads:
            ranges = (float(doodad[name]) for name in ('scaleMin', 'scaleMax', 'rotationMin', 'rotationMax'))
            key = (doodad['file'], doodad['followSlope'], *ranges)
            sources[doodad['file']] = doodad
            density = plants.setdefault(key, np.zeros(len(triangles), dtype=np.float32))
            density[effect_of == int(effect_id)] += amount * doodad['weight'] / total

    objects = []
    for (path, *settings), density in plants.items():
        faces = density > 0
        source = load_source(path) if faces.any() else None
        if source is None:
            continue

        mesh, _ = build_mesh(f'Foliage_{source.name}', positions, None, (), [(triangles[faces], None)])
        mesh.materials.clear()
        attribute = mesh.attributes.new(_ATTRIBUTE, 'FLOAT', 'FACE')
        attribute.data.foreach_set('value', density[faces])

        obj = bpy.data.objects.new(mesh.name, mesh)
        obj.parent = tile
        mark_source(obj, sources[path].get('sourceFile'), sources[path].get('fileDataID'))
        collection.objects.link(obj)

        modifier = obj.modifiers.new(GROUP_NAME, 'NODES')
        modifier.node_group = _node_group()
        seed = crc32(f'{tile.name} {path}'.encode()) & 0xFFFF
        for (name, _, _), value in zip(_INPUTS, (source, *settings, seed)):
            compat.set_modifier_input(modifier, name, value)

        objects.append(obj)

    return objects


def is_foliage(obj):
    """Whether an object places plants, instead of being something itself."""
    return GROUP_NAME in obj.modifiers


def find_group(obj):
    """The node group of a foliage object, or else that of any foliage in the file."""
    for modifier in obj.modifiers if obj else ():
        if modifier.type == 'NODES' and modifier.node_group and VIEWPORT_NODE in modifier.node_group.nodes:
            return modifier.node_group

    return bpy.data.node_groups.get(GROUP_NAME)


def _node_group():
    tree = bpy.data.node_groups.get(GROUP_NAME)
    if tree is not None:
        return tree

    tree = bpy.data.node_groups.new(GROUP_NAME, 'GeometryNodeTree')
    tree.is_modifier = True
    tree.interface.new_socket('Geometry', in_out='INPUT', socket_type='NodeSocketGeometry')
    for name, kind, default in _INPUTS:
        socket = tree.interface.new_socket(name, in_out='INPUT', socket_type=kind)
        if default is not None:
            socket.default_value = default

    tree.interface.new_socket('Geometry', in_out='OUTPUT', socket_type='NodeSocketGeometry')

    b = NodeBuilder(tree)
    inputs = b.new('NodeGroupInput').outputs

    def value(name, amount):
        node = b.new('ShaderNodeValue', name=name, label=name)
        node.outputs[0].default_value = amount
        return node.outputs[0]

    def random(low, high, salt):
        node = b.new('FunctionNodeRandomValue', data_type='FLOAT')
        # older versions have sockets with the same name for each data type.
        sockets = {socket.name: socket for socket in node.inputs if socket.enabled}
        b.set(sockets['Min'], low)
        b.set(sockets['Max'], high)
        b.set(sockets['Seed'], b.add(inputs['Seed'], salt))
        return next(socket for socket in node.outputs if socket.enabled)

    def switch(kind, condition, false, true):
        node = b.new('GeometryNodeSwitch', input_type=kind)
        b.set(node.inputs['Switch'], condition)
        b.set(node.inputs['False'], false)
        b.set(node.inputs['True'], true)
        return node.outputs[0]

    normal = b.new('ShaderNodeSeparateXYZ')
    b.set(normal.inputs[0], b.new('GeometryNodeInputNormal').outputs[0])

    density = b.new('GeometryNodeInputNamedAttribute', data_type='FLOAT')
    density.inputs['Name'].default_value = _ATTRIBUTE

    points = b.new('GeometryNodeDistributePointsOnFaces', distribute_method='RANDOM')
    b.set(points.inputs['Mesh'], inputs['Geometry'])
    b.set(points.inputs['Selection'], b.math('GREATER_THAN', normal.outputs['Z'], _MIN_NORMAL_Z))
    b.set(points.inputs['Density'], b.mul(density.outputs['Attribute'], value(DENSITY_NODE, 1.0)))
    b.set(points.inputs['Seed'], inputs['Seed'])

    # what the viewport shows is part of what is rendered, rather than placed differently.
    shown = switch('FLOAT', b.new('GeometryNodeIsViewport').outputs[0], 1.0, value(VIEWPORT_NODE, 0.25))

    yaw = b.new('ShaderNodeCombineXYZ')
    b.set(yaw.inputs['Z'], b.math('RADIANS', random(inputs['Rotation Min'], inputs['Rotation Max'], 1)))
    upright = b.new('FunctionNodeEulerToRotation')
    b.set(upright.inputs[0], yaw.outputs[0])
    sloped = b.new('FunctionNodeRotateRotation', rotation_space='LOCAL')
    b.set(sloped.inputs['Rotation'], points.outputs['Rotation'])
    b.set(sloped.inputs['Rotate By'], upright.outputs[0])

    model = b.new('GeometryNodeObjectInfo', transform_space='ORIGINAL')
    b.set(model.inputs['Object'], inputs['Model'])
    b.set(model.inputs['As Instance'], True)

    instances = b.new('GeometryNodeInstanceOnPoints')
    b.set(instances.inputs['Points'], points.outputs['Points'])
    b.set(instances.inputs['Selection'], b.math('LESS_THAN', random(0.0, 1.0, 3), shown))
    b.set(instances.inputs['Instance'], model.outputs['Geometry'])
    b.set(instances.inputs['Rotation'], switch('ROTATION', inputs['Follow Slope'], upright.outputs[0], sloped.outputs[0]))
    b.set(instances.inputs['Scale'], random(inputs['Scale Min'], inputs['Scale Max'], 2))

    b.set(b.new('NodeGroupOutput').inputs[0], instances.outputs[0])
    b.layout()
    return tree
