# SPDX-FileCopyrightText: 2026 Tzeentchnet
# SPDX-License-Identifier: GPL-2.0-or-later
"""Mesh construction from numpy arrays."""

import bpy
import numpy as np

UV_NAMES = ('UVMap', 'UV2Map', 'UV3Map', 'UV4Map')


def to_z_up(vectors):
    """Convert the Y-up vectors written by wow.export into Blender's Z-up space."""
    out = np.empty_like(vectors)
    out[:, 0] = vectors[:, 0]
    out[:, 1] = -vectors[:, 2]
    out[:, 2] = vectors[:, 1]
    return out


def clean_faces(triangles):
    """Mask of faces that are neither degenerate nor repeats of an earlier face."""
    ordered = np.sort(triangles, axis=1).astype(np.int64)
    valid = (ordered[:, 0] != ordered[:, 1]) & (ordered[:, 1] != ordered[:, 2])

    order = np.lexsort((ordered[:, 2], ordered[:, 1], ordered[:, 0]))
    in_order = ordered[order]
    repeated = np.zeros(len(triangles), dtype=bool)
    # lexsort is stable, so the first of each run is the first in file order.
    repeated[order[1:]] = np.all(in_order[1:] == in_order[:-1], axis=1)

    return valid & ~repeated


def _set_attribute(mesh, name, key, values):
    mesh.attributes[name].data.foreach_set(key, values.ravel())


def build_mesh(name, positions, normals, uvs, parts, attributes=None):
    """Create a mesh.

    positions/normals are Z-up, uvs have a bottom-left origin and parts is a list
    of (triangles, material or None). attributes has further values for each row of
    `positions` by their name, which are either numbers or colors. Returns (mesh, used),
    where `used` maps mesh vertices back to rows of `positions`.
    """
    mesh = bpy.data.meshes.new(name)
    slots = {}
    chunks, chunk_slots = [], []

    for triangles, material in parts:
        if not len(triangles):
            continue

        if material not in slots:
            slots[material] = len(slots)
            mesh.materials.append(material)

        chunks.append(triangles)
        chunk_slots.append(np.full(len(triangles), slots[material], dtype=np.int32))

    if not chunks:
        return mesh, np.empty(0, dtype=np.int64)

    triangles = np.concatenate(chunks)
    material_index = np.concatenate(chunk_slots)

    keep = clean_faces(triangles)
    if not keep.all():
        triangles, material_index = triangles[keep], material_index[keep]

    # a glTF primitive references the vertices of the entire model, so compact them.
    used, corners = np.unique(triangles, return_inverse=True)
    corners = corners.reshape(-1).astype(np.int32)
    face_count = len(triangles)

    mesh.vertices.add(len(used))
    mesh.loops.add(len(corners))
    mesh.polygons.add(face_count)

    # attributes are plain arrays which numpy can be copied into as a whole, whereas
    # the properties of vertices, loops and polygons are set one element at a time.
    _set_attribute(mesh, 'position', 'vector', np.nan_to_num(positions[used]).astype(np.float32))
    _set_attribute(mesh, '.corner_vert', 'value', corners)
    mesh.polygons.foreach_set('loop_start', np.arange(0, face_count * 3, 3, dtype=np.int32))
    if len(slots) > 1:
        mesh.attributes.new('material_index', 'INT', 'FACE')
        _set_attribute(mesh, 'material_index', 'value', material_index)

    for uv_name, uv in zip(UV_NAMES, uvs):
        layer = mesh.uv_layers.new(name=uv_name, do_init=False)
        layer.uv.foreach_set('vector', np.nan_to_num(uv[used[corners]]).astype(np.float32).ravel())

    for attribute_name, values in (attributes or {}).items():
        if values.ndim == 1:
            mesh.attributes.new(attribute_name, 'FLOAT', 'POINT')
            _set_attribute(mesh, attribute_name, 'value', np.ascontiguousarray(values[used], dtype=np.float32))
            continue

        rgba = np.ones((len(used), 4), dtype=np.float32)
        rgba[:, :values.shape[1]] = values[used]
        attribute = mesh.color_attributes.new(name=attribute_name, type='FLOAT_COLOR', domain='POINT')
        attribute.data.foreach_set('color', rgba.ravel())

    mesh.update(calc_edges=True)
    mesh.validate()

    if normals is not None:
        custom = np.nan_to_num(normals[used]).astype(np.float32)
        length = np.linalg.norm(custom, axis=1, keepdims=True)
        # a zero vector tells Blender to fall back to the computed normal.
        custom = np.divide(custom, length, out=np.zeros_like(custom), where=length > 1e-6)
        # the values are read one by one, which is several times faster from a list.
        mesh.normals_split_custom_set_from_vertices(custom.tolist())

    return mesh, used


def add_vertex_groups(obj, used, named_parts):
    """Create one vertex group per named part, from (name, triangles) pairs."""
    lookup = np.full(int(used.max()) + 1 if len(used) else 0, -1, dtype=np.int64)
    lookup[used] = np.arange(len(used))

    for name, triangles in named_parts:
        if not len(triangles):
            continue

        members = np.unique(triangles)
        members = members[members < len(lookup)]
        members = lookup[members]
        members = members[members >= 0]
        obj.vertex_groups.new(name=name).add(members.tolist(), 1.0, 'REPLACE')
