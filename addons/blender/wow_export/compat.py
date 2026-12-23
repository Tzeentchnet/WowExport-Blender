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


def set_anisotropic_filter(scene, level):
    """Keep textures sharp at shallow angles, which used to be a user preference only (5.2)."""
    if hasattr(scene.render, 'anisotropic_filter'):
        scene.render.anisotropic_filter = level
