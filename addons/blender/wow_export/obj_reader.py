# SPDX-License-Identifier: GPL-2.0-or-later
"""numpy reader for the OBJ/MTL files written by wow.export.

OBJWriter emits each kind of record as one contiguous run, so a run can be
handed to numpy in a single call rather than being split line by line.
"""

import re
from dataclasses import dataclass, field

import numpy as np


class ObjError(ValueError):
    pass


class EmptyObjError(ObjError):
    """The model has no geometry, which is normal for pure particle effects."""


@dataclass
class ObjGroup:
    name: str
    material: str | None = None
    triangles: np.ndarray = field(default_factory=lambda: np.empty((0, 3), dtype=np.int32))


@dataclass
class ObjFile:
    positions: np.ndarray
    normals: np.ndarray | None
    colors: np.ndarray | None
    uvs: list
    groups: list
    mtllib: str | None


_RUN_END = {}


def _run_end(data, start, key):
    """Offset at which the run of lines beginning with `key` stops."""
    pattern = _RUN_END.get(key)
    if pattern is None:
        pattern = _RUN_END[key] = re.compile(rb'\n(?!' + re.escape(key) + rb' )')

    match = pattern.search(data, start)
    return match.start() if match else len(data)


def _floats(block, key):
    rows = block.count(b'\n') + 1
    values = np.fromstring(block.replace(key + b' ', b''), dtype=np.float64, sep=' ')

    if values.size == 0 or values.size % rows:
        raise ObjError(f'malformed "{key.decode()}" records')

    return values.reshape(rows, -1).astype(np.float32)


def _triangles(block):
    first = block.split(b'\n', 1)[0].split()[1:]
    if len(first) != 3:
        raise ObjError('only triangulated OBJ files are supported')

    # each corner is v, v/vt, v//vn or v/vt/vn; wow.export uses the same index
    # for all of them so only the first is needed.
    per_corner = len(first[0].replace(b'/', b' ').split())
    rows = block.count(b'\n') + 1
    values = np.fromstring(block.replace(b'f ', b'').replace(b'/', b' '), dtype=np.int64, sep=' ')

    if values.size != rows * 3 * per_corner:
        raise ObjError('malformed "f" records')

    return (values.reshape(rows, 3, per_corner)[:, :, 0] - 1).astype(np.int32)


def _stack(blocks):
    if not blocks:
        return None

    return blocks[0] if len(blocks) == 1 else np.concatenate(blocks)


def read_obj(path):
    with open(path, 'rb') as fp:
        data = fp.read().replace(b'\r', b'').strip()

    blocks = {}
    groups = []
    mtllib = None
    pos, size = 0, len(data)

    while pos < size:
        line_end = data.find(b'\n', pos)
        if line_end == -1:
            line_end = size

        key, _, rest = data[pos:line_end].partition(b' ')

        if key in (b'v', b'vn', b'vc') or key.startswith(b'vt'):
            line_end = _run_end(data, pos, key)
            blocks.setdefault(key, []).append(_floats(data[pos:line_end], key))
        elif key == b'f':
            line_end = _run_end(data, pos, key)
            if not groups:
                groups.append(ObjGroup('Mesh'))

            tris = _triangles(data[pos:line_end])
            group = groups[-1]
            group.triangles = np.concatenate((group.triangles, tris)) if len(group.triangles) else tris
        elif key == b'g':
            groups.append(ObjGroup(rest.decode('utf-8').strip()))
        elif key == b'usemtl':
            if not groups:
                groups.append(ObjGroup('Mesh'))

            groups[-1].material = rest.decode('utf-8').strip()
        elif key == b'mtllib':
            mtllib = rest.decode('utf-8').strip()

        pos = line_end + 1

    positions = _stack(blocks.get(b'v'))
    if positions is None:
        raise EmptyObjError('file contains no vertices')

    count = len(positions)
    normals = _stack(blocks.get(b'vn'))
    colors = _stack(blocks.get(b'vc'))

    for group in groups:
        tris = group.triangles
        if len(tris) and (tris.min() < 0 or tris.max() >= count):
            raise ObjError(f'group {group.name} references vertices that do not exist')

    uv_keys = sorted((k for k in blocks if k.startswith(b'vt')), key=lambda k: int(k[2:] or 1))
    uvs = [uv[:, :2] for uv in (_stack(blocks[k]) for k in uv_keys) if len(uv) == count]

    return ObjFile(
        positions=positions[:, :3],
        normals=normals if normals is not None and len(normals) == count else None,
        colors=colors if colors is not None and len(colors) == count else None,
        uvs=uvs,
        groups=groups,
        mtllib=mtllib,
    )


def read_mtl(path):
    """Return {material name: texture path as written}."""
    materials = {}
    name = None

    with open(path, encoding='utf-8') as fp:
        for line in fp:
            key, _, rest = line.strip().partition(' ')
            if key == 'newmtl':
                name = rest.strip()
            elif key == 'map_Kd' and name is not None:
                materials[name] = rest.strip()

    return materials
