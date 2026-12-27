# SPDX-FileCopyrightText: 2026 Tzeentchnet
# SPDX-License-Identifier: GPL-2.0-or-later
"""Turns exported files into .blend files.

This is not part of the user interface: wow.export runs it in a background
Blender, sending one JSON message per line and receiving one JSON result per job. The files
to convert are part of what is sent, so that nothing has to be written to disk.
"""

import json
import os
import sys
import traceback

import bpy
from mathutils import Vector

if sys.platform == 'win32':
    import msvcrt

# this runs from the wow.export installation, so do not leave anything behind there.
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from wow_export import compat, skins  # noqa: E402
from wow_export.files import MemoryFiles  # noqa: E402
from wow_export.importer import Importer, ImportSettings  # noqa: E402

PREFIX = 'WOW_EXPORT '
FPS = 30


def _send(**message):
    # other output of Blender may not have ended its line.
    sys.stdout.write(f'\n{PREFIX}{json.dumps(message)}\n')
    sys.stdout.flush()


def _bounds():
    points = [
        obj.matrix_world @ corner
        for obj in bpy.context.scene.objects if obj.type == 'MESH'
        for corner in map(Vector, obj.bound_box)
    ]
    if not points:
        return None, 0.0

    low = Vector([min(p[axis] for p in points) for axis in range(3)])
    high = Vector([max(p[axis] for p in points) for axis in range(3)])
    return (low + high) / 2, (high - low).length


def _set_up_views():
    """Have the file open with everything in view, showing the materials."""
    bpy.context.view_layer.update()
    center, size = _bounds()

    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type != 'VIEW_3D':
                continue

            space = area.spaces.active
            space.shading.type = 'MATERIAL'
            if center is not None:
                space.region_3d.view_location = center
                space.region_3d.view_distance = max(size * 1.2, 0.1)
                space.clip_end = max(space.clip_end, size * 10)


def _show_skins(root):
    """Have the file open with the menu of skins in view, which is a modifier of the mesh."""
    modifier = skins.find_modifier(root)
    if modifier is None:
        return

    for obj in bpy.context.view_layer.objects:
        obj.select_set(obj == modifier.id_data)

    bpy.context.view_layer.objects.active = modifier.id_data
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type == 'PROPERTIES':
                area.spaces.active.context = 'MODIFIER'


def _show_events():
    """Have the events of animations in view when opening the Action Editor, they are hidden by default."""
    for screen in bpy.data.screens:
        for area in screen.areas:
            for space in area.spaces:
                if space.type == 'DOPESHEET_EDITOR':
                    space.show_pose_markers = True


def _set_frame_range(obj):
    animation = obj.animation_data if obj else None
    action = animation.action if animation else None
    if action is None:
        return

    scene = bpy.context.scene
    scene.frame_start = int(action.frame_start)
    scene.frame_end = max(round(action.frame_end), 1)
    scene.frame_set(scene.frame_start)


def _convert(job, files):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.preferences.filepaths.save_version = 0

    scene = bpy.context.scene
    scene.render.fps = FPS
    compat.set_anisotropic_filter(scene, 'FILTER_16')

    settings = ImportSettings(pack_textures=True, **job.get('settings', {}))
    collection = scene.collection
    if settings.join_tiles:
        collection = bpy.data.collections.new(os.path.splitext(os.path.basename(job['out']))[0])
        scene.collection.children.link(collection)

    importer = Importer(settings, collection, files)
    root = [importer.import_file(source) for source in job['sources']][0]

    # everything goes in a collection, so that it can be appended to other files as one.
    if scene.collection.objects:
        children = list(scene.collection.children)
        collection = bpy.data.collections.new(os.path.splitext(os.path.basename(job['out']))[0])
        scene.collection.children.link(collection)
        for obj in list(scene.collection.objects):
            collection.objects.link(obj)
            scene.collection.objects.unlink(obj)

        for child in children:
            collection.children.link(child)
            scene.collection.children.unlink(child)

    scene.camera = next((obj for obj in scene.collection.all_objects if obj.type == 'CAMERA'), None)
    _set_frame_range(root)
    _set_up_views()
    _show_skins(root)
    _show_events()

    os.makedirs(os.path.dirname(job['out']), exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=job['out'], compress=True, check_existing=False)
    return importer


def main():
    if sys.platform == 'win32':
        # otherwise line endings within files would be converted.
        msvcrt.setmode(sys.stdin.fileno(), os.O_BINARY)

    files = MemoryFiles()
    _send(ready=True)

    while line := sys.stdin.buffer.readline():
        job = json.loads(line)
        if 'file' in job:
            files.add(job['file'], sys.stdin.buffer.read(job['size']))
            continue

        if 'reset' in job:
            files.clear()
            continue

        try:
            importer = _convert(job, files)
        except Exception as error:  # noqa: BLE001 - reported to wow.export
            traceback.print_exc()
            _send(id=job['id'], error=f'{type(error).__name__}: {error}')
        else:
            _send(id=job['id'], warnings=importer.warnings, left_out=+importer.left_out)


if __name__ == '__main__':
    main()
