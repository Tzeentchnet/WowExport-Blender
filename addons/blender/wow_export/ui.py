# SPDX-FileCopyrightText: 2026 Tzeentchnet
# SPDX-License-Identifier: GPL-2.0-or-later
"""Operators, panels and drag and drop."""

import os
import sys
import time

import bpy
from bpy.props import BoolProperty, CollectionProperty, EnumProperty, StringProperty
from bpy_extras.io_utils import ImportHelper, poll_file_object_drop

from . import compat, foliage, rig, skins
from .importer import Importer, ImportSettings, collision_path, hide_collection, layer_collections


def last_export_path():
    """File in which the app lists what it exported last (the nw.js data path).

    The original wow.export can be installed as well, so this is whichever was used most recently.
    Outside of Windows, versions of nw.js differ in whether the path includes the Default folder.
    """
    if sys.platform == 'win32':
        base = os.environ.get('LOCALAPPDATA', os.path.expanduser('~'))
        paths = [os.path.join(base, '{}', 'User Data', 'Default', 'last_export')]
    elif sys.platform == 'darwin':
        base = os.path.expanduser('~/Library/Application Support/{}')
        paths = [os.path.join(base, 'Default', 'last_export'), os.path.join(base, 'last_export')]
    else:
        base = os.path.join(os.environ.get('XDG_CONFIG_HOME') or os.path.expanduser('~/.config'), '{}')
        paths = [os.path.join(base, 'Default', 'last_export'), os.path.join(base, 'last_export')]

    paths = [path.format(name) for name in ('WowExport-Blender', 'wow.export') for path in paths]
    return max(paths, key=lambda file: os.path.getmtime(file) if os.path.isfile(file) else 0)


def _append_blend(context, path):
    """Append everything from a .blend file exported by wow.export."""
    known_libraries = set(bpy.data.libraries)
    with bpy.data.libraries.load(path) as (source, target):
        target.scenes = source.scenes
        target.actions = source.actions

    root = None
    for scene in target.scenes:
        # this is not part of the collections themselves.
        layers = [layer for view_layer in scene.view_layers for layer in layer_collections(view_layer.layer_collection)]
        hidden = [layer.collection for layer in layers if layer.hide_viewport]

        for collection in scene.collection.children:
            context.collection.children.link(collection)
            root = root or next((obj for obj in collection.all_objects if obj.parent is None), None)

        for collection in hidden:
            hide_collection(context.view_layer, collection)

        bpy.data.scenes.remove(scene)

    # nothing is linked to the file, but Blender still lists it.
    for library in set(bpy.data.libraries) - known_libraries:
        bpy.data.libraries.remove(library)

    return root


def _import_files(operator, context, paths, settings):
    if context.mode != 'OBJECT':
        bpy.ops.object.mode_set(mode='OBJECT')

    bpy.ops.object.select_all(action='DESELECT')

    if settings.import_collision:
        # collision is imported along with its model, if that has also been chosen.
        with_model = {collision_path(path) for path in paths}
        paths = [path for path in paths if path not in with_model]

    importer = Importer(settings)
    started = time.perf_counter()
    imported = 0

    context.window_manager.progress_begin(0, len(paths))
    try:
        for index, path in enumerate(paths):
            context.window_manager.progress_update(index)
            try:
                obj = _append_blend(context, path) if path.lower().endswith('.blend') else importer.import_file(path)
            except (OSError, ValueError, KeyError, IndexError, TypeError) as error:
                operator.report({'ERROR'}, f'Could not import {os.path.basename(path)}: {error}')
                continue

            imported += 1
            if obj is not None and obj.name in context.view_layer.objects:
                obj.select_set(True)
                context.view_layer.objects.active = obj
    finally:
        context.window_manager.progress_end()

    if not imported:
        return {'CANCELLED'}

    if importer.warnings:
        operator.report({'WARNING'}, f'{len(importer.warnings)} item(s) were skipped, see the console. First: {importer.warnings[0]}')

    operator.report({'INFO'}, f'Imported {imported} file(s) in {time.perf_counter() - started:.1f}s')
    return {'FINISHED'}


class ImportOptions:
    import_textures: BoolProperty(name='Textures', description='Create materials using the exported textures', default=True)
    pack_textures: BoolProperty(name='Pack Into .blend', description='Store textures inside the .blend file instead of referencing the exported images', default=False)
    use_alpha: BoolProperty(name='Transparency', description='Use the blend modes and alpha channels of the original materials', default=True)
    emissive_materials: BoolProperty(name='Emissive Blend Modes', description='Recreate additive and unlit materials with emission shaders. Disable if exporting to other software', default=True)
    uv_animations: BoolProperty(name='Texture Animations', description='Animate scrolling and rotating textures', default=True)
    vertex_colors: BoolProperty(name='Vertex Colors', description='Light rooms like in the game with the light which is baked into buildings, and add the shading of terrain', default=True)
    simple_materials: BoolProperty(name='Simple Materials', description='Only have what other software understands: one texture and UV map for each surface, and no reflections, vertex colors or animated materials. Glows and other effects are left out', default=False)
    terrain_blending: BoolProperty(name='Blend Terrain Layers', description='Blend terrain textures using exported alpha maps', default=True)
    import_animations: BoolProperty(name='Animations', description='Create an Action for every exported animation (glTF/GLB)', default=True)
    import_events: BoolProperty(name='Animation Events', description='Mark footsteps, attack hits and other events with pose markers in each Action (glTF/GLB)', default=True)
    import_attachments: BoolProperty(name='Attachment Points', description='Create an empty for every exported attachment point (glTF/GLB)', default=True)
    import_billboards: BoolProperty(name='Billboards', description='Have flares, beams and similar parts always face the active camera, like they do in the game (glTF/GLB)', default=True)
    import_particles: BoolProperty(name='Particle Emitters', description='Create an empty with the settings of every exported particle emitter (glTF/GLB)', default=True)
    import_cameras: BoolProperty(name='Cameras', description='Create the exported cameras, which the game uses for portraits (glTF/GLB)', default=True)
    import_collision: BoolProperty(name='Collision', description='Import the collision of models if it was exported, as a wireframe which is not rendered', default=True)
    separate_geosets: BoolProperty(name='Separate Geosets', description='Create one object per geoset rather than joining them. This does not apply to WMOs or models placed on maps', default=False)
    geoset_groups: BoolProperty(name='Geoset Vertex Groups', description='Create a vertex group for each geoset', default=False)
    import_wmo: BoolProperty(name='WMOs', description='Import the buildings placed on map tiles', default=True)
    import_wmo_sets: BoolProperty(name='WMO Doodads', description='Import the doodads placed inside WMOs', default=True)
    import_m2: BoolProperty(name='Doodads', description='Import the doodads placed on map tiles', default=True)
    import_gobj: BoolProperty(name='Game Objects', description='Import the game objects placed on map tiles', default=True)
    import_liquid: BoolProperty(name='Liquids', description='Import the water, lava and slime of map tiles and WMOs', default=True)
    import_foliage: BoolProperty(name='Foliage', description='Scatter grass and other small plants over map tiles', default=True)
    set_collections: BoolProperty(name='Collection per Doodad Set', description='Sort the doodads of a WMO into one collection per doodad set', default=False)
    allow_duplicates: BoolProperty(name='Allow Duplicates', description='Import objects again if they are listed by several map tiles', default=False)


_SECTIONS = (
    ('Model', (
        'import_animations', 'import_events', 'import_attachments', 'import_billboards', 'import_particles', 'import_cameras',
        'import_collision', 'separate_geosets', 'geoset_groups',
    )),
    ('Materials', ('import_textures', 'pack_textures', 'simple_materials', 'use_alpha', 'emissive_materials', 'uv_animations', 'vertex_colors')),
    ('Maps and WMOs', (
        'import_wmo', 'import_wmo_sets', 'set_collections', 'import_m2', 'import_gobj', 'import_liquid',
        'import_foliage', 'terrain_blending', 'allow_duplicates',
    )),
)


class WOWEXPORT_OT_import(bpy.types.Operator, ImportHelper, ImportOptions):
    """Import models and maps exported by wow.export"""
    bl_idname = 'import_scene.wow_export'
    bl_label = 'Import from wow.export'
    bl_options = {'PRESET', 'UNDO'}

    filename_ext = '.glb'
    filter_glob: StringProperty(default='*.obj;*.gltf;*.glb', options={'HIDDEN'})
    files: CollectionProperty(type=bpy.types.OperatorFileListElement, options={'HIDDEN', 'SKIP_SAVE'})
    directory: StringProperty(subtype='DIR_PATH', options={'HIDDEN', 'SKIP_SAVE'})

    def invoke(self, context, event):
        return self.invoke_popup(context)

    def execute(self, context):
        paths = [os.path.join(self.directory, file.name) for file in self.files if file.name] or [self.filepath]
        return _import_files(self, context, paths, ImportSettings.from_operator(self))

    def draw(self, context):
        for title, names in _SECTIONS:
            header, body = self.layout.panel(f'WOWEXPORT_{title}')
            header.label(text=title)
            if body:
                for name in names:
                    body.prop(self, name)


class WOWEXPORT_OT_import_last(bpy.types.Operator):
    """Import everything from the most recent export made with wow.export"""
    bl_idname = 'wow_export.import_last'
    bl_label = 'Import Last Export'
    bl_options = {'REGISTER', 'UNDO'}

    def execute(self, context):
        try:
            with open(last_export_path(), encoding='utf-8') as fp:
                lines = fp.read().splitlines()
        except OSError:
            self.report({'ERROR'}, 'Nothing has been exported with wow.export yet')
            return {'CANCELLED'}

        paths = []
        for line in lines:
            # lines are TYPE_FORMAT:path, for example M2_GLB:C:\export\model.glb
            kind, _, path = line.strip().partition(':')
            if kind.endswith(('_OBJ', '_GLTF', '_GLB', '_BLEND')) and path not in paths:
                paths.append(path)

        if not paths:
            self.report({'WARNING'}, 'The last export has no files which can be imported')
            return {'CANCELLED'}

        return _import_files(self, context, paths, ImportSettings())


def _rig_of(context):
    obj = context.object
    if obj is not None and obj.type == 'MESH':
        obj = obj.find_armature()

    return obj if obj is not None and obj.type == 'ARMATURE' else None


_action_items = []


def _list_actions(self, context):
    # Blender requires that the strings returned here stay referenced.
    armature = _rig_of(context)
    prefix = f'{armature.data.name}_' if armature else None
    _action_items[:] = [
        (action.name, action.name.removeprefix(prefix), '')
        for action in bpy.data.actions if prefix and 'wow_animation_id' in action and action.name.startswith(prefix)
    ]
    return _action_items


class WOWEXPORT_OT_play_action(bpy.types.Operator):
    """Switch the armature to another animation and fit the playback range to it"""
    bl_idname = 'wow_export.play_action'
    bl_label = 'Choose Animation'
    bl_options = {'REGISTER', 'UNDO'}
    bl_property = 'action'

    action: EnumProperty(name='Animation', items=_list_actions)

    @classmethod
    def poll(cls, context):
        return _rig_of(context) is not None

    def invoke(self, context, event):
        context.window_manager.invoke_search_popup(self)
        return {'RUNNING_MODAL'}

    def execute(self, context):
        action = bpy.data.actions.get(self.action)
        if action is None:
            return {'CANCELLED'}

        rig.assign_action(_rig_of(context), action)
        context.scene.frame_start = int(action.frame_start)
        context.scene.frame_end = max(round(action.frame_end), 1)
        context.scene.frame_set(context.scene.frame_start)
        return {'FINISHED'}


class WOWEXPORT_PT_sidebar(bpy.types.Panel):
    bl_label = 'wow.export'
    bl_idname = 'WOWEXPORT_PT_sidebar'
    bl_space_type = 'VIEW_3D'
    bl_region_type = 'UI'
    bl_category = 'wow.export'

    def draw(self, context):
        layout = self.layout
        layout.operator_context = 'INVOKE_DEFAULT'
        layout.operator(WOWEXPORT_OT_import.bl_idname, text='Import...', icon='IMPORT')
        layout.operator(WOWEXPORT_OT_import_last.bl_idname, icon='FILE_REFRESH')

        modifier = skins.find_modifier(context.object)
        if modifier:
            layout.separator()
            layout.label(text='Skin')
            compat.draw_modifier_input(layout, modifier, skins.INPUT)

        armature = _rig_of(context)
        if armature and armature.animation_data and armature.animation_data.action:
            layout.separator()
            layout.label(text='Animation')
            name = armature.animation_data.action.name.removeprefix(f'{armature.data.name}_')
            layout.operator(WOWEXPORT_OT_play_action.bl_idname, text=name, icon='ACTION')

        group = foliage.find_group(context.object)
        if group and group.users:
            layout.separator()
            layout.label(text='Foliage')
            for name in (foliage.DENSITY_NODE, foliage.VIEWPORT_NODE):
                if name in group.nodes:
                    layout.prop(group.nodes[name].outputs[0], 'default_value', text=name)


class WOWEXPORT_FH_import(bpy.types.FileHandler):
    bl_idname = 'WOWEXPORT_FH_import'
    bl_label = 'wow.export'
    bl_import_operator = WOWEXPORT_OT_import.bl_idname
    bl_file_extensions = '.obj;.gltf;.glb'

    @classmethod
    def poll_drop(cls, context):
        return poll_file_object_drop(context)


def _menu_import(self, context):
    self.layout.operator(WOWEXPORT_OT_import.bl_idname, text='wow.export (.obj/.gltf/.glb)')


_classes = (
    WOWEXPORT_OT_import,
    WOWEXPORT_OT_import_last,
    WOWEXPORT_OT_play_action,
    WOWEXPORT_PT_sidebar,
    WOWEXPORT_FH_import,
)


def register():
    for cls in _classes:
        bpy.utils.register_class(cls)

    bpy.types.TOPBAR_MT_file_import.append(_menu_import)


def unregister():
    bpy.types.TOPBAR_MT_file_import.remove(_menu_import)
    for cls in reversed(_classes):
        bpy.utils.unregister_class(cls)
