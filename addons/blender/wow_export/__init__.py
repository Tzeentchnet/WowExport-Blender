# SPDX-FileCopyrightText: 2026 Tzeentchnet
# SPDX-License-Identifier: GPL-2.0-or-later
"""wow.export extension for Blender 5.0 and newer."""

from . import ui


def register():
    ui.register()


def unregister():
    ui.unregister()
