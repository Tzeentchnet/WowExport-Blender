# SPDX-FileCopyrightText: 2026 Tzeentchnet
# SPDX-License-Identifier: GPL-2.0-or-later
"""Models with a skeleton and animations, no matter which kind of file they are from.

Everything is still as wow.export has it: Y is up, and quaternions have their real part last.
"""

import json
import struct
from dataclasses import dataclass, field

import numpy as np

# kinds of tracks, and how many numbers their values have.
TRANSLATION, ROTATION, SCALE = range(3)
TRACK_WIDTHS = (3, 4, 3)


@dataclass
class Bone:
    name: str
    parent: int  # -1 for those without
    pivot: list  # bones have no rotation or scale of their own at rest
    billboard: str | None = None  # "spherical" or the axis it turns around to face the camera
    pose: dict = field(default_factory=dict)  # translation, rotation and scale for models without animations


@dataclass
class Point:
    """Something that follows a bone, with its position in the space of the model."""
    name: str
    bone: int
    position: list
    info: object  # ID of an attachment point, or the settings of a particle emitter
    rotation: list | None = None  # for those which do not have the axes of the model


@dataclass
class Camera:
    name: str
    position: list
    rotation: list
    near: float
    far: float
    fov: float


@dataclass
class Image:
    name: str
    data: memoryview | None = None
    path: str | None = None  # for those which are files


@dataclass
class Material:
    name: str
    image: int | None = None
    blend: int = 0  # only used by meshes without a state
    threshold: float = 0.5


@dataclass
class Vertices:
    positions: np.ndarray
    normals: np.ndarray
    uvs: list
    joints: np.ndarray | None = None  # up to four bones for each vertex
    weights: np.ndarray | None = None
    bone: int | None = None  # for what follows a single bone instead, such as weapons
    position: list | None = None
    glow: np.ndarray | None = None  # only buildings have these
    light: np.ndarray | None = None
    blend: np.ndarray | None = None  # how much there is of each layer


@dataclass
class Mesh:
    name: str
    vertices: int
    triangles: np.ndarray
    material: int | None = None
    state: dict | None = None  # how the game renders it, unknown for files of old versions
    skins: list | None = None  # images for each of the skins, None for those without this mesh
    building_state: dict | None = None


@dataclass
class Animation:
    name: str
    id: int | None
    variation: int
    moves_bones: bool
    info: dict  # its duration, speed and events, with times in seconds
    is_renamed: bool = False  # someone chose this name, instead of it being that of the game


@dataclass
class Keyframes:
    """Those of all animations and bones for a kind of track, one after another."""
    times: np.ndarray
    values: np.ndarray


@dataclass
class Scene:
    meshes: list
    vertices: list
    images: list
    materials: list
    units: str = 'yards'  # everything has already been converted to these, see space.py
    front: str = '+X'
    scale: float = 1.0
    skins: dict | None = None  # names of all "skins" and which of them is "selected"
    tracks: list = field(default_factory=list)  # opacity and tint of surfaces, which the state of meshes refers to
    cameras: list = field(default_factory=list)
    bones: list = field(default_factory=list)
    attachments: list = field(default_factory=list)
    emitters: list = field(default_factory=list)
    animations: list = field(default_factory=list)
    # rows of animation, bone, kind of track, first keyframe, number of keyframes, and whether these are steps.
    channels: np.ndarray = field(default_factory=lambda: np.empty((0, 6), dtype=np.int32))
    # the same without the animation, for tracks which loop on their own no matter which one is playing.
    loops: list = field(default_factory=list)
    keyframes: list = field(default_factory=lambda: [
        Keyframes(np.empty((0, 1), dtype=np.float32), np.empty((0, width), dtype=np.float32)) for width in TRACK_WIDTHS])


_LISTS = {
    'meshes': Mesh, 'vertices': Vertices, 'images': Image, 'materials': Material, 'cameras': Camera,
    'bones': Bone, 'attachments': Point, 'emitters': Point, 'animations': Animation, 'keyframes': Keyframes,
}


def read_scene(data):
    """Read what SceneWriter of wow.export has written.

    Both are always from the same version, as this only ever goes to a background Blender.
    """
    data = memoryview(data)
    length, = struct.unpack_from('<I', data)
    start = 4 + length

    def read(entry):
        if 'array' not in entry:
            return entry

        offset, size, kind, width = entry['array']
        block = data[start + offset:start + offset + size]
        return block if width is None else np.frombuffer(block, dtype=kind).reshape(-1, width)

    info = json.loads(bytes(data[4:start]), object_hook=read)
    for name, kind in _LISTS.items():
        info[name] = [kind(**entry) for entry in info.get(name, ())]

    return Scene(**info)
