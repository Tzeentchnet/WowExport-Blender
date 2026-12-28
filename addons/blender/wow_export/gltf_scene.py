# SPDX-FileCopyrightText: 2026 Tzeentchnet
# SPDX-License-Identifier: GPL-2.0-or-later
"""Models from the glTF files of wow.export, including those of earlier versions."""

import re

import numpy as np

from .materials import Blend
from .scene import ROTATION, SCALE, TRACK_WIDTHS, TRANSLATION, Animation, Bone, Camera, Image, Keyframes, Material, Mesh, Point, Scene, Vertices

_ANIM_NAME = re.compile(r'^(.*) \(ID (\d+) variation (\d+)\)$')

_KINDS = {'translation': TRANSLATION, 'rotation': ROTATION, 'scale': SCALE}
_BLEND = {'MASK': Blend.ALPHA_KEY, 'BLEND': Blend.ALPHA}


def _extras(entry):
    return entry.get('extras', {}).get('wow_export', {})


def read_gltf_scene(gltf):
    root = gltf.json
    info = _extras(root)
    scene = Scene(
        meshes=[], vertices=[], images=_read_images(gltf), materials=_read_materials(root),
        units=info.get('units', 'yards'), front=info.get('front', '+X'),
        scale=root['nodes'][0].get('scale', (1.0,))[0],
        skins={key: info[key] for key in ('skins', 'selected')} if info.get('skins') else None,
        tracks=info.get('tracks', ()),
        cameras=_read_cameras(root),
    )

    attached = {}
    if root.get('skins'):
        joints = {node: index for index, node in enumerate(root['skins'][0]['joints'])}
        attached = _read_bones(gltf, scene, joints)
        _read_animations(gltf, scene, joints)

    _read_meshes(gltf, scene, attached)
    return scene


def _read_images(gltf):
    names = {}
    for material in gltf.json.get('materials', ()):
        texture = material.get('pbrMetallicRoughness', {}).get('baseColorTexture')
        if texture:
            names.setdefault(gltf.json['textures'][texture['index']]['source'], material['name'])

    images = []
    for index in range(len(gltf.json.get('images', ()))):
        path, data = gltf.image(index)
        images.append(Image(names.get(index, f'image_{index}'), data, path))

    return images


def _read_materials(root):
    materials = []
    for material in root.get('materials', ()):
        texture = material.get('pbrMetallicRoughness', {}).get('baseColorTexture')
        materials.append(Material(
            material['name'], None if texture is None else root['textures'][texture['index']]['source'],
            _BLEND.get(material.get('alphaMode'), 0), material.get('alphaCutoff', 0.5)))

    return materials


def _read_cameras(root):
    cameras = []
    for node in root['nodes']:
        if 'camera' in node:
            lens = root['cameras'][node['camera']]['perspective']
            cameras.append(Camera(node['name'], node['translation'], node['rotation'], lens['znear'], lens['zfar'], lens['yfov']))

    return cameras


def _read_bones(gltf, scene, joints):
    """Read the bones and what is attached to them. Returns the (bone, position) of meshes by their node."""
    root = gltf.json
    nodes = root['nodes']
    parent_of = {child: index for index, node in enumerate(nodes) for child in node.get('children', ())}

    # WoW bones have no rest rotation, so an inverse bind matrix is just -pivot.
    pivots = -gltf.accessor(root['skins'][0]['inverseBindMatrices'])[:, 12:15]

    attached = {}
    for node, index in joints.items():
        joint = nodes[node]
        translation = np.zeros(3, dtype=np.float32)
        while True:
            # step over the "_p" prefix nodes, which are not joints themselves.
            translation += nodes[node].get('translation', (0, 0, 0))
            node = parent_of.get(node)
            if node is None or node in joints:
                break

        parent = joints.get(node, -1)
        pivot = pivots[index]

        # exports without animations have a pose for bones which only place equipment and attachment points.
        pose = {name: joint[name] for name in ('rotation', 'scale') if name in joint}
        moved = translation - (pivot - pivots[parent] if parent >= 0 else pivot)
        if np.abs(moved).max() > 1e-4:
            pose['translation'] = moved.tolist()

        scene.bones.append(Bone(joint.get('name') or f'bone_{index}', parent, pivot.tolist(), _extras(joint).get('billboard'), pose))

        for child in joint.get('children', ()):
            info = _extras(nodes[child])
            position = (pivot + np.array(nodes[child].get('translation', (0, 0, 0)), dtype=np.float32)).tolist()
            if 'particles' in info:
                scene.emitters.append(Point(nodes[child]['name'], index, position, info['particles'], nodes[child].get('rotation')))
            elif info.get('attachment') is not None:
                scene.attachments.append(Point(nodes[child]['name'], index, position, info['attachment']))
            elif 'mesh' in nodes[child]:
                attached[child] = index, tuple(position)

    return attached


def _read_animations(gltf, scene, joints):
    root = gltf.json

    # exports without bone prefixes include the rest offset in the translation of bones.
    offsets = [np.array(root['nodes'][node].get('translation', (0, 0, 0)), dtype=np.float32) for node in joints]
    times = [[] for _ in TRACK_WIDTHS]
    values = [[] for _ in TRACK_WIDTHS]
    counts = [0 for _ in TRACK_WIDTHS]

    def add(sampler, bone, kind):
        frames = gltf.accessor(sampler['input'])
        output = gltf.accessor(sampler['output'])
        first = counts[kind]
        counts[kind] += len(frames)
        times[kind].append(frames)
        values[kind].append(output - offsets[bone] if kind == TRANSLATION else output)
        return bone, kind, first, len(frames), sampler.get('interpolation') == 'STEP'

    # animations have these repeated for as long as they take.
    scene.loops = [add(loop, joints[loop['node']], _KINDS[loop['path']]) for loop in _extras(root['skins'][0]).get('loops', ())]
    looping = {(bone, kind) for bone, kind, *_ in scene.loops}

    channels = []
    for index, animation in enumerate(root.get('animations', ())):
        info = _extras(animation)
        duration = info.get('duration', 0.0)
        moves_bones = False

        for channel in animation['channels']:
            target = channel['target']
            bone, kind = joints.get(target['node']), _KINDS.get(target['path'])
            if bone is None or kind is None:
                continue

            moves_bones = True
            sampler = animation['samplers'][channel['sampler']]
            duration = max(duration, root['accessors'][sampler['input']].get('max', (0,))[0])
            if (bone, kind) not in looping:
                channels.append((index, *add(sampler, bone, kind)))

        # those with a name of their own have the rest next to it.
        match = _ANIM_NAME.match(animation['name']) if 'id' not in info else None
        name, animation_id, variation = match.groups() if match else (animation['name'], info.get('id'), info.get('variation', 0))
        scene.animations.append(Animation(
            name, None if animation_id is None else int(animation_id), int(variation), moves_bones, {**info, 'duration': duration}, 'id' in info))

    if channels:
        scene.channels = np.array(channels, dtype=np.int32)

    for kind, entries in enumerate(times):
        if entries:
            scene.keyframes[kind] = Keyframes(np.concatenate(entries), np.concatenate(values[kind]))


def _read_meshes(gltf, scene, attached):
    known = {}
    for index, node in enumerate(gltf.json['nodes']):
        if 'mesh' not in node:
            continue

        # geosets of one model share their vertex data, equipment brings its own.
        mesh = gltf.json['meshes'][node['mesh']]
        primitive = mesh['primitives'][0]
        attributes = primitive['attributes']
        key = attributes['POSITION'], attached.get(index)
        if key not in known:
            known[key] = len(scene.vertices)
            scene.vertices.append(_read_vertices(gltf, attributes, 'skin' in node, *(key[1] or ())))

        extras = mesh.get('extras', {})
        scene.meshes.append(Mesh(
            node['name'], known[key], gltf.accessor(primitive['indices']).reshape(-1, 3).astype(np.int32), primitive.get('material', 0),
            extras.get('wow_export'), extras.get('wow_export_skins'), extras.get('wow_export_wmo')))


def _read_vertices(gltf, attributes, is_skinned, bone=None, position=None):
    def read(name):
        return gltf.accessor(attributes[name]) if name in attributes else None

    uvs = []
    while f'TEXCOORD_{len(uvs)}' in attributes:
        uvs.append(read(f'TEXCOORD_{len(uvs)}'))

    glow = read('_WOW_GLOW')
    return Vertices(
        read('POSITION'), read('NORMAL'), uvs,
        read('JOINTS_0') if is_skinned else None, read('WEIGHTS_0') if is_skinned else None,
        bone, position, None if glow is None else glow[:, 0], read('_WOW_LIGHT'), read('_WOW_BLEND'))
