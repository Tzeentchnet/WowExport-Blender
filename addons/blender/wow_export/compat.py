# SPDX-FileCopyrightText: 2026 Tzeentchnet
# SPDX-License-Identifier: GPL-2.0-or-later
"""Features that only some of the supported Blender versions have."""

import bpy

# 5.2 allows the Scene Time node of geometry nodes in materials. The type itself is older,
# so that it exists does not tell whether a material can use it.
SHADER_TIME_NODE = bpy.app.version >= (5, 2, 0)


def set_thin_wall(principled):
    """Treat the surface as a sheet instead of the boundary of a solid (5.2)."""
    socket = principled.inputs.get('Thin Wall')
    if socket is not None:
        socket.default_value = True


def exclude_from_lights(material):
    """Have Cycles treat the surface like any other, instead of as one of the lights of the scene.

    Its brightness stays the same. This is for large surfaces which are only a little bright, as
    each of their triangles would be a light of its own, which is slow and makes renders noisy.
    """
    # Cycles is an add-on, which can be disabled.
    if hasattr(material, 'cycles'):
        material.cycles.emission_sampling = 'NONE'


def set_anisotropic_filter(scene, level):
    """Keep textures sharp at shallow angles, which used to be a user preference only (5.2)."""
    if hasattr(scene.render, 'anisotropic_filter'):
        scene.render.anisotropic_filter = level


def draw_modifier_input(layout, modifier, name):
    """Show an input of a geometry nodes modifier in a panel."""
    item = next(item for item in modifier.node_group.interface.items_tree if item.name == name and item.in_out == 'INPUT')
    if hasattr(modifier, 'properties'):
        layout.prop(getattr(modifier.properties.inputs, item.identifier), 'value', text='')
    else:
        layout.prop(modifier, f'["{item.identifier}"]', text='')


def set_modifier_input(modifier, name, value):
    """Set an input of a geometry nodes modifier, which are actual properties since 5.2."""
    item = next(item for item in modifier.node_group.interface.items_tree if item.name == name and item.in_out == 'INPUT')
    if hasattr(modifier, 'properties'):
        getattr(modifier.properties.inputs, item.identifier).value = value
    else:
        modifier[item.identifier] = value
