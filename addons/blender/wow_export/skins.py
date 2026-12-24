# SPDX-FileCopyrightText: 2026 Tzeentchnet
# SPDX-License-Identifier: GPL-2.0-or-later
"""Models with several skins, as listed in the sidebar of wow.export.

The mesh has the geosets of every skin. A geometry nodes modifier has a menu to choose a skin,
which removes the geosets it does not have and assigns its materials. This is part of the file,
so it also works without the extension.
"""

from dataclasses import dataclass

import bpy
import numpy as np

from .geometry import build_mesh, clean_faces
from .nodes import NodeBuilder

INPUT = 'Skin'

# each skin has an attribute with the material slot of every face, or -1 for hidden faces.
_ATTRIBUTE = 'wow_skin_'


@dataclass
class Geoset:
    name: str
    triangles: np.ndarray
    materials: dict  # skin index -> material, without the skins that do not have this geoset


def build_skinned_mesh(name, positions, normals, uvs, geosets, skin_count, selected):
    """Like build_mesh(), with the attributes for add_modifier()."""
    geosets = [geoset for geoset in geosets if geoset.materials]
    faces = [geoset.triangles[clean_faces(geoset.triangles)] for geoset in geosets]

    # geosets can use the same vertices, which would make faces of alternatives that are never
    # shown together repeats of each other. Blender does not allow those, so give each its own.
    rows, parts = [], []
    offset = 0
    for geoset, triangles in zip(geosets, faces):
        used, corners = np.unique(triangles, return_inverse=True)
        rows.append(used)
        # what the mesh looks like without the modifier does not matter for hidden geosets.
        material = geoset.materials.get(selected, next(iter(geoset.materials.values())))
        parts.append((corners.reshape(-1, 3).astype(np.int32) + offset, material))
        offset += len(used)

    rows = np.concatenate(rows) if rows else np.empty(0, dtype=np.int64)
    normals = None if normals is None else normals[rows]
    mesh, used = build_mesh(name, positions[rows], normals, [uv[rows] for uv in uvs], parts)

    slots = {material: index for index, material in enumerate(mesh.materials)}
    for skin in range(skin_count):
        values = [np.full(len(triangles), -1, dtype=np.int32) for triangles in faces]
        shown = [index for index, geoset in enumerate(geosets) if skin in geoset.materials]

        for index in shown:
            material = geosets[index].materials[skin]
            if material not in slots:
                slots[material] = len(slots)
                mesh.materials.append(material)

            values[index][:] = slots[material]

        # the same faces can be part of several geosets that are shown together, only keep the first.
        if shown:
            keep = clean_faces(np.concatenate([faces[index] for index in shown]))
            ends = np.cumsum([len(faces[index]) for index in shown])
            for index, mask in zip(shown, np.split(keep, ends[:-1])):
                values[index][~mask] = -1

        attribute = mesh.attributes.new(f'{_ATTRIBUTE}{skin}', 'INT', 'FACE')
        if len(mesh.polygons):
            attribute.data.foreach_set('value', np.concatenate(values))

    return mesh, rows[used]


def _create_group(names, selected):
    group = bpy.data.node_groups.new('WoW Skins', 'GeometryNodeTree')
    group.is_modifier = True
    group.interface.new_socket('Geometry', in_out='OUTPUT', socket_type='NodeSocketGeometry')
    group.interface.new_socket('Geometry', in_out='INPUT', socket_type='NodeSocketGeometry')
    menu = group.interface.new_socket(INPUT, in_out='INPUT', socket_type='NodeSocketMenu')
    menu.description = 'Appearance of the model, which changes its geosets and textures'

    b = NodeBuilder(group)
    source = b.new('NodeGroupInput').outputs

    switch = b.new('GeometryNodeMenuSwitch', data_type='STRING')
    switch.enum_items.clear()
    for name in names:
        switch.enum_items.new(name)

    b.set(switch.inputs[0], source[INPUT])
    for index in range(len(names)):
        switch.inputs[index + 1].default_value = f'{_ATTRIBUTE}{index}'

    # the names of items are only known to the menu once it is linked to the switch.
    menu.default_value = switch.enum_items[selected].name

    slot = b.new('GeometryNodeInputNamedAttribute', data_type='INT')
    b.set(slot.inputs['Name'], switch.outputs[0])
    slot = next(output for output in slot.outputs if output.name == 'Attribute' and output.enabled)

    hidden = b.new('FunctionNodeCompare', data_type='INT', operation='LESS_THAN')
    first, second = [socket for socket in hidden.inputs if socket.enabled]
    b.set(first, slot)
    b.set(second, 0)

    visible = b.new('GeometryNodeDeleteGeometry', domain='FACE')
    b.set(visible.inputs['Geometry'], source['Geometry'])
    b.set(visible.inputs['Selection'], hidden.outputs[0])

    materials = b.new('GeometryNodeSetMaterialIndex')
    b.set(materials.inputs['Geometry'], visible.outputs[0])
    b.set(materials.inputs['Material Index'], slot)

    b.set(b.new('NodeGroupOutput').inputs['Geometry'], materials.outputs[0])
    b.layout()
    return group


def add_modifier(obj, names, selected):
    """Add the menu to an object of which the mesh is from build_skinned_mesh()."""
    modifier = obj.modifiers.new(INPUT, 'NODES')
    # its inputs start with the defaults of the group.
    modifier.node_group = _create_group(names, selected)
    return modifier


def find_modifier(obj):
    """The modifier of an object, or that of the model if obj is its armature."""
    if obj is None:
        return None

    for candidate in (obj, *obj.children) if obj.type == 'ARMATURE' else (obj,):
        for modifier in candidate.modifiers:
            group = modifier.node_group if modifier.type == 'NODES' else None
            if group and INPUT in group.interface.items_tree and candidate.type == 'MESH' and f'{_ATTRIBUTE}0' in candidate.data.attributes:
                return modifier

    return None
