# SPDX-FileCopyrightText: 2026 Tzeentchnet
# SPDX-License-Identifier: GPL-2.0-or-later
"""Prototype: the worker of the extension, which can also build scenes that were not sent as glTF."""

import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.dont_write_bytecode = True
sys.path[:0] = [HERE, os.path.join(HERE, '..', '..', 'addons', 'blender')]

import bpy  # noqa: E402
import scene_builder  # noqa: E402
from wow_export import gltf_reader, rig, worker  # noqa: E402
from wow_export.importer import Importer  # noqa: E402

times = {}


def timed(owner, name, label):
    original = getattr(owner, name)

    def wrapper(*args, **kwargs):
        start = time.perf_counter()
        try:
            return original(*args, **kwargs)
        finally:
            times[label] = times.get(label, 0) + time.perf_counter() - start

    setattr(owner, name, wrapper)


import_gltf = Importer._import_gltf


def import_scene(self, path):
    data = self.files.read(path)
    if not data.startswith(scene_builder.MAGIC):
        return import_gltf(self, path)

    return scene_builder.build(self, data, os.path.splitext(os.path.basename(path))[0])


convert = worker._convert


def report(job, files):
    times.clear()
    try:
        return convert(job, files)
    finally:
        print('TIME ' + json.dumps({key: round(value, 3) for key, value in times.items()}))


Importer._import_gltf = import_scene
worker._convert = report
timed(gltf_reader.Gltf, '__init__', 'read')
timed(scene_builder.Scene, '__init__', 'read')
timed(rig, 'create_actions', 'actions')
timed(scene_builder, '_create_actions', 'actions')
timed(Importer, 'import_file', 'build')
worker.main()
