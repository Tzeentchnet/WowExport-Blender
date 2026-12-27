# SPDX-FileCopyrightText: 2026 Tzeentchnet
# SPDX-License-Identifier: MIT
"""Checks that .blend files with other units, another front or origin only differ in this from those without.

blender --background --factory-startup --python-exit-code 1 --python compare_space.py -- <tolerance> <file> <other files>
"""

import json
import sys

import bpy
import numpy as np

UNITS = {'yards': 1.0, 'metres': 0.9144}
TURNS = {'+X': 0, '+Y': 90, '-Y': -90}

# in between keyframes, and at another place than any of the axes.
FRAMES = (0, 7, 20)
CAMERA = (5.0, -3.0, 2.0)

# some vertices have faces in opposite directions. Their normal is a matter of rounding.
UNDEFINED_NORMALS = 0.02


class Conversion:
    def __init__(self, root):
        self.units = root.get('wow_units', 'yards')
        self.front = root.get('wow_front', '+X')
        x, y, z = root.get('wow_origin', (0.0, 0.0, 0.0))
        angle = np.radians(TURNS[self.front])
        self.origin = np.array((y, -x, z))
        self.turn = np.array(((np.cos(angle), -np.sin(angle), 0), (np.sin(angle), np.cos(angle), 0), (0, 0, 1)))
        self.scale = UNITS[self.units]

    def points(self, points):
        return (points - self.origin) @ self.turn.T * self.scale

    def axes(self, axes, keeps_own):
        """keeps_own is for what has its own axes, instead of those of the model."""
        return self.turn @ axes if keeps_own else self.turn @ axes @ self.turn.T


def multiply(matrix, points):
    # Blender would do this with 32-bit numbers.
    matrix = np.array(matrix, dtype=np.float64)
    return points @ matrix[:3, :3].T + matrix[:3, 3]


def axes_of(matrix):
    axes = np.array(matrix, dtype=np.float64)[:3, :3]
    length = np.linalg.norm(axes, axis=0)
    return np.divide(axes, length, out=np.zeros_like(axes), where=length > 1e-6)


def describe(place_camera):
    """Points, axes and colors of everything in the scene, during all animations."""
    scene = bpy.context.scene
    camera = bpy.data.objects.new('Test Camera', bpy.data.cameras.new('Test Camera'))
    scene.collection.objects.link(camera)
    place_camera(camera)
    scene.camera = camera

    armatures = [obj for obj in scene.objects if obj.type == 'ARMATURE']
    # materials have actions as well, for textures which move.
    actions = [action for action in bpy.data.actions if action.slots and action.slots[0].target_id_type == 'OBJECT']
    actions = sorted(actions, key=lambda action: action.name) if armatures else []
    points, axes, colors = {}, {}, {}

    def add(prefix):
        graph = bpy.context.evaluated_depsgraph_get()
        for obj in scene.objects:
            name = f'{prefix}{obj.name}'
            evaluated = obj.evaluated_get(graph)
            matrix = evaluated.matrix_world
            points[name] = multiply(matrix, np.zeros((1, 3)))
            axes[name] = axes_of(matrix), obj.type in {'CAMERA', 'LIGHT'} or 'wow_emitter_type' in obj

            if obj.type == 'MESH':
                mesh = evaluated.data
                vertices = np.empty(len(mesh.vertices) * 3, dtype=np.float32)
                mesh.vertices.foreach_get('co', vertices)
                points[f'{name} vertices'] = multiply(matrix, vertices.reshape(-1, 3).astype(np.float64))

                corners = np.empty(len(obj.data.loops) * 3, dtype=np.float32)
                obj.data.corner_normals.foreach_get('vector', corners)
                axes[f'{name} normals'] = axes_of(matrix) @ corners.reshape(-1, 3).T, True

                for attribute in obj.data.color_attributes:
                    values = np.empty(len(attribute.data) * 4, dtype=np.float32)
                    attribute.data.foreach_get('color', values)
                    colors[f'{name} {attribute.name}'] = values
            elif obj.type == 'ARMATURE':
                for bone in evaluated.pose.bones:
                    points[f'{name} {bone.name}'] = multiply(matrix @ bone.matrix, np.zeros((1, 3)))
                    axes[f'{name} {bone.name}'] = axes_of(matrix @ bone.matrix), False

    if not actions:
        bpy.context.view_layer.update()
        add('')

    for action in actions:
        armatures[0].animation_data.action = action
        armatures[0].animation_data.action_slot = action.slots[0]
        for frame in FRAMES:
            scene.frame_set(frame)
            add(f'{action.name} {frame}: ')

    return points, axes, colors


def find_root(file):
    bpy.ops.wm.open_mainfile(filepath=file, load_ui=False)
    roots = [obj for obj in bpy.context.scene.objects if obj.parent is None]
    return next((obj for obj in roots if any(key in obj for key in ('wow_units', 'wow_front', 'wow_origin'))), roots[0])


def main():
    tolerance, file, *others = sys.argv[sys.argv.index('--') + 1:]
    for other in others:
        conversion = Conversion(find_root(other))
        start = conversion.origin + CAMERA

        def place(camera, position):
            camera.location = position
            camera.rotation_euler = (1.1, 0.0, 0.7)

        def place_converted(camera):
            place(camera, conversion.points(start[None])[0])
            camera.rotation_euler.z += np.radians(TURNS[conversion.front])

        points, axes, colors = describe(place_converted)
        find_root(file)
        expected_points, expected_axes, expected_colors = describe(lambda camera: place(camera, start))

        # these only have a place in their vertices, such as terrain.
        for name in [name for name, value in expected_points.items() if name in points and not value.any() and not points[name].any()]:
            del expected_points[name], points[name]

        missing = set(points) ^ set(expected_points) | set(axes) ^ set(expected_axes) | set(colors) ^ set(expected_colors)
        distances = {name: float(np.abs(conversion.points(value) - points[name]).max(initial=0)) for name, value in expected_points.items() if name in points}
        turned = {name: float((np.abs(conversion.axes(*value) - axes[name][0]) > 2e-3).any(axis=0).mean()) for name, value in expected_axes.items() if name in axes}

        wrong = [name for name, distance in distances.items() if distance > float(tolerance)]
        wrong += [f'{name} (axes)' for name, share in turned.items() if share > UNDEFINED_NORMALS]
        wrong += [name for name, value in expected_colors.items() if name in colors and np.abs(value - colors[name]).max(initial=0) > 1e-6]
        print('SPACE ' + json.dumps({
            'units': conversion.units, 'front': conversion.front, 'origin': [float(value) for value in conversion.origin], 'compared': len(points) + len(axes), 'colored': len(colors),
            'distance': max(distances.values()), 'missing': sorted(missing)[:20], 'wrong': len(wrong), 'examples': wrong[:20],
        }), flush=True)


main()
