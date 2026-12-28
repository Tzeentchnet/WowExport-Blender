# SPDX-FileCopyrightText: 2026 Tzeentchnet
# SPDX-License-Identifier: GPL-2.0-or-later
"""Turns files exported by wow.export into Blender objects."""

import csv
import io
import json
import os
from base64 import b64decode
from collections import Counter
from dataclasses import dataclass, field, fields, replace
from itertools import takewhile
from math import radians

import bpy
import numpy as np
from mathutils import Euler, Matrix, Quaternion

from . import foliage, materials, rig, simple, skins
from .files import DiskFiles, mark_source
from .geometry import add_vertex_groups, build_mesh, to_z_up
from .gltf_reader import Gltf
from .gltf_scene import read_gltf_scene
from .obj_reader import EmptyObjError, ObjError, read_mtl, read_obj
from .scene import read_scene
from .space import Space

MAP_HALF = 51200 / 3
LIQUID_UNIT = 33.33333 / 8
TERRAIN_UNIT = 1600 / 3 / 256  # half of the distance between vertices
TILE_CHUNKS = 16  # in each direction
LIQUID_TEXTURE_SCALE = 0.06  # how often textures of liquids repeat for each yard, see LiquidRenderer.js

_WORLD_YAW = Matrix.Rotation(radians(-90), 4, 'Z')

# in place of the material of a surface which is not imported
_LEFT_OUT = object()


@dataclass
class ImportSettings:
    import_textures: bool = True
    pack_textures: bool = False
    use_alpha: bool = True
    emissive_materials: bool = True
    uv_animations: bool = True
    vertex_colors: bool = True
    terrain_blending: bool = True
    simple_materials: bool = False
    import_animations: bool = True
    import_events: bool = True
    import_attachments: bool = True
    import_billboards: bool = True
    import_particles: bool = True
    import_cameras: bool = True
    import_collision: bool = True
    separate_geosets: bool = False
    geoset_groups: bool = False
    import_wmo: bool = True
    import_wmo_sets: bool = True
    import_m2: bool = True
    import_gobj: bool = True
    import_liquid: bool = True
    import_foliage: bool = True
    set_collections: bool = False
    allow_duplicates: bool = False

    # these are only for .blend exports, and do not apply to models which have been converted already.
    units: str = 'yards'
    front: str = '+X'
    origin: tuple | None = None

    # also only for those, if they are for a part of a map rather than its tiles.
    join_tiles: bool = False

    def __post_init__(self):
        if self.simple_materials:
            self.emissive_materials = self.uv_animations = self.vertex_colors = False

    @classmethod
    def from_operator(cls, operator):
        return cls(**{f.name: getattr(operator, f.name) for f in fields(cls) if hasattr(operator, f.name)})


@dataclass
class Placement:
    model: 'Model'
    matrix: Matrix
    set_name: str = ''
    source: tuple = ()


@dataclass
class Model:
    """An imported OBJ which can be placed any number of times, sharing its data."""
    name: str
    mesh: bpy.types.Mesh
    used: np.ndarray
    groups: list
    path: str = ''
    children: list = field(default_factory=list)


def collision_path(path):
    """Where the collision of a model is exported to."""
    return os.path.splitext(path)[0] + '.phys.obj'


def layer_collections(parent):
    """All collections of a view layer below another one, which have what is only true for this view layer."""
    for child in parent.children:
        yield child
        yield from layer_collections(child)


def hide_collection(view_layer, collection):
    """Hide a collection, the same as the eye in the Outliner.

    With the other ways, Blender does not update the objects in it. Scripts would get wrong positions.
    """
    for layer in layer_collections(view_layer.layer_collection):
        if layer.collection == collection:
            layer.hide_viewport = True


class Importer:
    """State shared by everything imported in one go, so repeats are only loaded once."""

    def __init__(self, settings, collection=None, files=None):
        self.settings = settings
        self.space = Space(settings.units, settings.front, settings.origin)
        self.files = files or DiskFiles()
        self.collection = collection or bpy.context.collection
        self.models = {}
        self.collisions = {}
        self.materials = {}
        self.images = {}
        self.plants = {}
        self.terrain = {}
        self.split_images = set()
        self.map_collections = {}
        self.placed_ids = set()
        self.warnings = []
        self.left_out = Counter()  # by simple materials
        self.counted = set()
        self.objects = []

        render = bpy.context.scene.render
        self.fps = render.fps / render.fps_base

    def warn(self, message):
        print(f'[wow.export] {message}')
        self.warnings.append(message)

    def _warn_once(self, message):
        if message not in self.warnings:
            self.warn(message)

    def import_file(self, path):
        extension = os.path.splitext(path)[1].lower()
        if extension in {'.gltf', '.glb'}:
            return self._import_gltf(path)

        if extension == '.scene':
            return self._create_scene(read_scene(self.files.read(path)), path)

        if extension != '.obj':
            raise ValueError(f'unsupported file type: {extension}')

        root = self._import_adt(path) if os.path.basename(path).startswith('adt_') else self._import_obj(path)
        self.space.mark(root)
        return root

    def _import_obj(self, path):
        name = os.path.splitext(os.path.basename(path))[0]
        model = self._load_model(path, self.settings.separate_geosets)
        collection = self.collection
        if model.children:
            collection = self._child_collection(collection, name)

        root = self._place(model, Matrix.Identity(4), None, collection, self.settings.set_collections)
        self._import_collision(path, name, root, collection)
        return root

    # -- shared helpers -----------------------------------------------------

    def _child_collection(self, parent, name):
        collection = bpy.data.collections.new(name)
        parent.children.link(collection)
        return collection

    def _map_collection(self, root, label):
        """The collection for one kind of object on a map. Tiles have the same if they have been joined."""
        key = root.name, label
        if key not in self.map_collections:
            self.map_collections[key] = self._child_collection(root, label)

        return self.map_collections[key]

    def _image(self, path):
        # terrain repeats the same few textures in every chunk, and Blender compares
        # the path against every image in the file each time one is loaded.
        image = self.images.get(path)
        if image is not None:
            return image

        image = self.files.image(path, self.settings.pack_textures) if path else None
        if image is not None:
            self.images[path] = image
        elif path:
            self.warn(f'texture not found: {path}')

        return image

    def _read_json(self, path):
        try:
            return json.loads(self.files.read(path))
        except (OSError, ValueError):
            return {}

    def _read_csv(self, path):
        text = io.StringIO(self.files.read(path).decode('utf-8'), newline='')
        return csv.DictReader(text, delimiter=';')

    def _create_object(self, model, parent, collection):
        obj = bpy.data.objects.new(model.name, model.mesh)
        obj.parent = parent
        collection.objects.link(obj)

        if self.settings.geoset_groups and model.groups:
            if model.mesh.users == 1:
                add_vertex_groups(obj, model.used, model.groups)
            else:
                # the weights live in the shared mesh, only the names are per object.
                for name, triangles in model.groups:
                    if len(triangles):
                        obj.vertex_groups.new(name=name)

        return obj

    def _place(self, model, matrix, parent, collection, by_set=False, collision=None):
        """collision is the collection for that of the model and its children, which is left out otherwise."""
        obj = self._create_object(model, parent, collection)
        obj.matrix_basis = matrix
        self.objects.append(obj)

        if collision is not None and model.path:
            self._import_collision(model.path, model.name, obj, collision)

        sets = {}
        for child in model.children:
            target = collection
            if by_set and child.set_name:
                if child.set_name not in sets:
                    sets[child.set_name] = self._child_collection(collection, child.set_name)

                target = sets[child.set_name]

            placed = self._place(child.model, child.matrix, obj, target, collision=collision)
            if child.source:
                mark_source(placed, *child.source)

        return obj

    def _import_collision(self, model_path, name, parent, collection):
        path = collision_path(model_path)
        if not self.settings.import_collision:
            return

        if path not in self.collisions:
            self.collisions[path] = self._read_collision(path, f'{name}_Collision') if self.files.exists(path) else None

        model = self.collisions[path]
        if model is not None:
            obj = self._create_object(model, parent, collection)
            obj.display_type = 'WIRE'
            obj.hide_render = True

    def _read_collision(self, path, name):
        try:
            source = read_obj(self.files.read(path))
        except EmptyObjError:
            return None
        except ValueError as error:
            self.warn(f'could not read {os.path.basename(path)}: {error}')
            return None

        parts = [(group.triangles, None) for group in source.groups]
        mesh, used = build_mesh(name, self.space.positions(to_z_up(source.positions)), None, (), parts)
        mesh.materials.clear()
        return Model(name, mesh, used, [(group.name, group.triangles) for group in source.groups])

    # -- OBJ ----------------------------------------------------------------

    def _load_model(self, path, separate_geosets=False):
        key = os.path.normcase(os.path.normpath(path)), separate_geosets
        if key not in self.models:
            self.models[key] = self._read_model(path, separate_geosets)

        return self.models[key]

    def _read_model(self, path, separate_geosets):
        obj = read_obj(self.files.read(path))
        base_dir, file_name = os.path.split(path)
        name = os.path.splitext(file_name)[0]
        meta = self._read_json(os.path.splitext(path)[0] + '.json')
        obj = replace(obj, uvs=_all_uvs(obj, meta))

        uvs, attributes = self._vertex_data(name, meta, obj, base_dir)
        group_materials = [None] * len(obj.groups)
        if self.settings.import_textures:
            textures = {}
            if obj.mtllib:
                try:
                    textures = read_mtl(self.files.read(os.path.join(base_dir, obj.mtllib)))
                except OSError:
                    self.warn(f'material library not found: {obj.mtllib}')

            textures = {k: _join(base_dir, v) for k, v in textures.items()}
            if self.settings.simple_materials and meta.get('fileType') == 'wmo':
                obj, group_materials = self._simplify_building(obj, meta, textures, base_dir)
                uvs = obj.uvs
            else:
                if name.startswith('adt_') and self.settings.terrain_blending:
                    obj, textures = self._split_alpha_maps(obj, textures, base_dir)
                    uvs = obj.uvs

                group_materials = self._group_materials(name, obj.groups, meta, textures, base_dir, len(uvs) > 1, attributes)

        positions = self.space.positions(to_z_up(obj.positions))
        normals = None if obj.normals is None else self.space.directions(to_z_up(obj.normals))
        csv_path = os.path.splitext(path)[0] + '_ModelPlacementInformation.csv'
        has_doodads = not name.startswith('adt_') and self.files.exists(csv_path)

        # the groups of WMOs are not geosets, those are for each material.
        batches = {name: [entry for entry in zip(obj.groups, group_materials) if entry[1] is not _LEFT_OUT]}
        if obj.groups and not batches[name] and not has_doodads:
            raise EmptyObjError('everything in it is an effect')

        if separate_geosets and not has_doodads and meta.get('fileType') != 'wmo':
            geosets = {}
            for group, material in batches[name]:
                if len(group.triangles):
                    geosets.setdefault(group.name, []).append((group, material))

            batches = geosets or batches

        models = []
        for model_name, batch in batches.items():
            parts = [(group.triangles, material) for group, material in batch]
            mesh, used = build_mesh(model_name, positions, normals, uvs, parts, attributes)
            models.append(Model(model_name, mesh, used, [(group.name, group.triangles) for group, _ in batch]))

        model = models[0]
        model.path = path
        model.children = [Placement(geoset, Matrix.Identity(4)) for geoset in models[1:]]

        if self.settings.import_wmo_sets and has_doodads:
            model.children.extend(self._read_doodads(csv_path, base_dir))

        if self.settings.import_liquid and meta.get('fileType') == 'wmo':
            model.children.extend(self._read_wmo_liquids(name, meta))

        return model

    def _vertex_data(self, name, meta, obj, base_dir):
        """UV layers used by materials, and further attributes for them by name."""
        uvs, attributes = obj.uvs, {}
        if self.settings.simple_materials:
            data = meta.get('vertexData') or {}
            self.left_out['uv_maps'] += max(len(uvs), 1) - 1
            self.left_out['vertex_colors'] += (obj.colors is not None) + bool(data.get('strength')) + bool(data.get('light'))
            return uvs[:1], attributes

        if obj.colors is not None:
            attributes[materials.BLEND_ATTRIBUTE] = obj.colors

        if name.startswith('adt_'):
            settings = self.settings
            if settings.import_textures and settings.terrain_blending and settings.vertex_colors:
                shading = self._terrain_shading(obj, base_dir)
                if shading is not None:
                    attributes[materials.SHADING_ATTRIBUTE] = shading

            return uvs, attributes

        data = meta.get('vertexData')
        if not data or data['vertices'] != len(obj.positions):
            return uvs, attributes

        if data.get('strength'):
            attributes[materials.GLOW_ATTRIBUTE] = np.frombuffer(b64decode(data['strength']), dtype=np.uint8).astype(np.float32) / 255

        if data.get('light') and self.settings.vertex_colors:
            light = np.frombuffer(b64decode(data['light']), dtype=np.uint8).reshape(-1, 3)
            attributes[materials.LIGHT_ATTRIBUTE] = materials.linear_colors(light / 127.5)

        return uvs, attributes

    def _group_materials(self, model_name, groups, meta, textures, base_dir, has_second_uv, attributes):
        kind = meta.get('fileType')

        if model_name.startswith('adt_'):
            has_shading = materials.SHADING_ATTRIBUTE in attributes
            return [self._terrain_material(group.material, textures, base_dir, has_shading) for group in groups]

        if kind == 'm2':
            # groups are written in submesh order, skipping disabled geosets; any
            # after that belong to equipment, which has no metadata.
            sections = [i for i, mesh in enumerate(meta['skin']['subMeshes']) if mesh.get('enabled', True)]
            units = {}
            for unit in meta['skin']['textureUnits']:
                units.setdefault(unit['skinSectionIndex'], []).append(unit)

            result = []
            for index, group in enumerate(groups):
                found = units.get(sections[index]) if index < len(sections) else None
                fallback = textures.get(group.material)
                if found is None:
                    result.append(self._textured_material(group.material, fallback))
                    continue

                layers = [self._m2_layer_from_meta(meta, unit, fallback if i == 0 else None, base_dir) for i, unit in enumerate(found)]
                if self._is_left_out(simple.is_model_effect(layers[0].blend), layers[0].opacity, group.triangles):
                    result.append(_LEFT_OUT)
                else:
                    result.append(self._m2_material(group.material or model_name, self._image, layers))

            return result

        if kind == 'wmo':
            indexes = _wmo_material_indexes(meta, groups)
            return [
                self._wmo_material(g.material, textures.get(g.material), meta, i, base_dir, has_second_uv, attributes)
                for g, i in zip(groups, indexes)
            ]

        return [self._textured_material(group.material, textures.get(group.material)) for group in groups]

    def _is_left_out(self, is_effect, opacity, triangles):
        """Whether simple materials can not show a surface, or it is hidden. opacity has the Tracks for it."""
        if not self.settings.simple_materials or not (is_effect or simple.still_opacity(opacity) == 0):
            return False

        self.left_out['effect_triangles' if is_effect else 'hidden_triangles'] += len(triangles)
        return True

    def _count_left_out(self, kind, key):
        """Count something about a material, which are used by any number of surfaces."""
        if (kind, key) not in self.counted:
            self.counted.add((kind, key))
            self.left_out[kind] += 1

    def _simplify_building(self, obj, meta, textures, base_dir):
        """The groups of a building and their materials, with a single texture for each triangle."""
        vertices = simple.LayeredVertices(obj)
        groups, result = [], []
        names = {_join(base_dir, t['fileNameExternal']): t.get('mtlName') for t in meta.get('textures', ()) if t.get('fileNameExternal')}

        def add(group, triangles, name, path, surface):
            groups.append(replace(group, material=name, triangles=triangles))
            result.append(None if name is None else self._cached(('simple', name, path, surface), lambda: materials.create_wmo_material(
                _display_name(name), [self._image(path)], surface, self.settings)))

        for group, index in zip(obj.groups, _wmo_material_indexes(meta, obj.groups)):
            info = meta['materials'][index] if index is not None and index < len(meta.get('materials', ())) else {}
            shader, blend = info.get('pixelShader', 0), info.get('blendMode', 0)
            if self._is_left_out(simple.is_building_effect(shader, blend), (), group.triangles):
                continue

            surface = simple.simplify_building_surface(materials.WMOSurface(shader, blend))
            if shader != materials.LAYERED_SHADER or obj.colors is None:
                add(group, group.triangles, group.material, textures.get(group.material), surface)
                if simple.has_extras(shader):
                    self._count_left_out('material_layers', (group.material, shader))

                continue

            # walls and floors which are painted with up to four materials.
            paths = [path if index < len(obj.uvs) else None for index, path in enumerate(self._layer_paths(info, meta, base_dir))]
            if not any(paths):
                add(group, group.triangles, group.material, textures.get(group.material), surface)
                continue

            weights = simple.layer_weights(obj.colors, [path is not None for path in paths])
            for layer, triangles in simple.split_layers(group.triangles, weights):
                path = paths[layer]
                add(group, vertices.use_layer(triangles, layer), names.get(path) or group.material or 'WMO', path, surface)

            self._count_left_out('material_layers', tuple(paths))

        return vertices.apply(groups=groups), result

    def _layer_paths(self, info, meta, base_dir):
        files = {t['fileDataID']: t.get('fileNameExternal') for t in meta.get('textures', ())}
        external = [files.get(info.get(slot, 0)) for slot in materials.LAYER_SLOTS]
        return [path and _join(base_dir, path) for path in external]

    def _cached(self, key, create):
        if key not in self.materials:
            self.materials[key] = create()

        return self.materials[key]

    def _textured_material(self, name, path, blend=0, extension='REPEAT', threshold=0.5):
        if name is None:
            return None

        return self._cached(
            ('textured', name, path, blend, extension),
            lambda: materials.create_textured_material(
                _display_name(name), self._image(path), self.settings, blend, extension, threshold),
        )

    def _m2_layer_from_meta(self, meta, unit, fallback, base_dir):
        render = meta['materials'][unit['materialIndex']]
        combos = meta.get('textureCombos', ())
        start, count = unit['textureComboIndex'], unit['textureCount']

        paths = []
        for index in combos[start:start + count]:
            external = meta['textures'][index].get('fileNameExternal') if index < len(meta['textures']) else None
            paths.append(_join(base_dir, external) if external else None)

        if fallback and (not paths or paths[0] is None):
            # textures assigned by the app at export time are only listed in the MTL.
            paths = [fallback, *paths[1:]]

        lookup = meta.get('textureTransformsLookup', ())
        table = meta.get('textureTransforms', ())
        first = unit.get('textureTransformComboIndex', 0xFFFF)
        transforms = []
        for slot in (first, first + 1):
            index = lookup[slot] if slot < len(lookup) else 0xFFFF
            transforms.append(table[index] if index < len(table) else None)

        tint, opacity, glow, fades = _meta_tracks(meta, unit)
        return materials.M2Surface(
            textures=paths, blend=render['blendingMode'], flags=render['flags'], shader=unit['shaderID'],
            texture_count=count, transforms=transforms, tint=tint, opacity=opacity, glow=glow, fades=fades,
        )

    def _m2_material(self, name, load, layers):
        """layers have whatever identifies their textures, which load turns into images."""
        if self.settings.simple_materials:
            surface = simple.simplify_model_surface(layers[0])
            key = name, tuple(surface.textures)
            if len(layers) > 1 or layers[0].texture_count > 1:
                self._count_left_out('material_layers', key)

            if simple.is_model_surface_animated(layers[0]):
                self._count_left_out('material_animations', key)

            layers = [surface]

        # without its texture, a layer would cover the one below.
        layers = [replace(e, textures=e.textures[:4 if e.fades else 3]) for i, e in enumerate(layers) if i == 0 or (e.textures and e.textures[0] is not None)]
        key = ('m2', name, *(
            (tuple(e.textures), e.blend, e.flags & 0x5, e.shader, e.texture_count, json.dumps(e.transforms), e.tint, tuple(e.opacity), e.glow, tuple(e.fades))
            for e in layers))

        def create():
            surface, *others = [replace(e, textures=[None if t is None else load(t) for t in e.textures]) for e in layers]
            surface.layers = others
            return materials.create_m2_material(_display_name(name), surface, self.settings, self.fps)

        return self._cached(key, create)

    def _wmo_material(self, name, path, meta, index, base_dir, has_second_uv, attributes):
        info = meta['materials'][index] if index is not None and index < len(meta.get('materials', ())) else {}

        has_light = materials.LIGHT_ATTRIBUTE in attributes
        files = {t['fileDataID']: t.get('fileNameExternal') for t in meta.get('textures', ())}

        def image(file_id):
            external = files.get(file_id)
            return self._image(_join(base_dir, external)) if external else None

        if info.get('pixelShader') == materials.LAYERED_SHADER:
            def create():
                diffuse = [image(info.get(slot, 0)) for slot in materials.LAYER_SLOTS]
                heights = [image(file_id) for file_id in (list(info.get('runtimeData', ())) + [0] * 4)[:4]]
                return materials.create_wmo_blend_material(_display_name(name or 'WMO'), diffuse, heights, has_light, self.settings)

            slots = tuple(info.get(slot, 0) for slot in materials.LAYER_SLOTS)
            return self._cached(('wmo20', slots, tuple(info.get('runtimeData', ())), has_light), create)

        if name is None:
            return None

        others = info.get('texture2', 0), info.get('texture3', 0)
        surface = materials.WMOSurface(
            info.get('pixelShader', 0), info.get('blendMode', 0), info.get('flags', 0), info.get('color1', 0),
            has_second_uv, materials.GLOW_ATTRIBUTE in attributes, has_light)
        return self._cached(('wmo', name, path, others, surface), lambda: materials.create_wmo_material(
            _display_name(name), [self._image(path), *map(image, others)], surface, self.settings))

    # -- placements ----------------------------------------------------------

    def _read_doodads(self, csv_path, base_dir):
        placements = []
        missing = set()

        for row in self._read_csv(csv_path):
            path = _join(base_dir, row['ModelFile'])
            model = self._placed_model(path, missing)
            if model is None:
                continue

            rotation = Quaternion([_number(row[f'Rotation{axis}']) for axis in 'WXYZ'])
            position = [_number(row[f'Position{axis}']) for axis in 'XYZ']
            matrix = self.space.matrix(Matrix.LocRotScale(position, rotation, (_scale(row),) * 3))
            source = row.get('SourceFile'), row.get('FileDataID')
            placements.append(Placement(model, matrix, row.get('DoodadSet') or '', source))

        return placements

    def _placed_model(self, path, missing):
        if path in missing:
            return None

        try:
            return self._load_model(path)
        except EmptyObjError:
            missing.add(path)
            return None
        except (OSError, ObjError, KeyError, IndexError, TypeError) as error:
            missing.add(path)
            self.warn(f'skipped {os.path.basename(path)}: {error}')
            return None

    def _import_adt(self, path):
        settings = self.settings
        base_dir, file_name = os.path.split(path)
        name = os.path.splitext(file_name)[0]

        root = self.collection if settings.join_tiles else self._child_collection(self.collection, name)
        try:
            tile = self._place(self._load_model(path), Matrix.Identity(4), None, root)
        except EmptyObjError:
            # a part of a tile can be nothing but the entrance of a cave.
            tile = bpy.data.objects.new(name, None)
            root.objects.link(tile)

        if settings.import_liquid:
            self._import_liquid(os.path.join(base_dir, name.replace('adt_', 'liquid_', 1) + '.json'), tile, root)

        if settings.import_foliage and tile.type == 'MESH':
            self._import_foliage(os.path.join(base_dir, name.replace('adt_', 'foliage_', 1) + '.json'), base_dir, tile, root)

        csv_path = os.path.join(base_dir, name + '_ModelPlacementInformation.csv')
        if not self.files.exists(csv_path):
            return tile

        enabled = {
            'm2': ('Doodads', settings.import_m2),
            'wmo': ('WMOs', settings.import_wmo),
            'gobj': ('GameObjects', settings.import_gobj),
        }
        missing = set()
        # there are hundreds, which would cover everything else if they were visible.
        collision = self._map_collection(root, 'Collision') if settings.import_collision else None

        for row in self._read_csv(csv_path):
            kind = (row.get('Type') or '').strip().lower()
            label, wanted = enabled.get(kind, (None, False))
            if not wanted:
                continue

            # objects that cross a tile border are listed by each tile they touch.
            unique = (kind, row.get('ModelId'))
            if kind != 'gobj' and not settings.allow_duplicates:
                if unique in self.placed_ids:
                    continue

            model = self._placed_model(_join(base_dir, row['ModelFile']), missing)
            if model is None:
                continue

            self.placed_ids.add(unique)
            matrix = _game_object_matrix(row, self.space) if kind == 'gobj' else _placement_matrix(row, self.space)
            obj = self._place(model, self.space.matrix(matrix), tile, self._map_collection(root, label), collision=collision)

            # those of game objects are from a table, and can be the same as one of the map.
            id_name = 'wow_game_object_id' if kind == 'gobj' else 'wow_placement_id'
            mark_source(obj, row.get('SourceFile'), row.get('FileDataID'), **{id_name: row.get('ModelId')})

        if collision is not None:
            if collision.objects:
                hide_collection(bpy.context.view_layer, collision)
            else:
                del self.map_collections[root.name, 'Collision']
                bpy.data.collections.remove(collision)

        return tile

    # -- terrain and liquid --------------------------------------------------

    def _terrain_info(self, base_dir, name):
        """Metadata of terrain with alpha maps, which is either for a chunk or the entire tile."""
        path = os.path.join(base_dir, f'{name}.json')
        if path not in self.terrain:
            self.terrain[path] = self._read_json(path)

        return self.terrain[path]

    def _terrain_shading(self, obj, base_dir):
        """The color which terrain is multiplied with at each vertex, or None if it has none."""
        shading = np.ones((len(obj.positions), 3), dtype=np.float32)
        is_shaded = False

        # vertices are 17 rows of alternately 9 and 8 for each chunk, but those which are only used by
        # holes can be missing. Their distance from the corner of the map tells which one it is.
        north, west, _ = self.space.origin or (0.0, 0.0, 0.0)
        columns, rows = np.rint((MAP_HALF - np.array((west, north)) - obj.positions[:, (0, 2)]) / TERRAIN_UNIT).astype(np.int64).T

        for group in obj.groups:
            colors = self._terrain_info(base_dir, group.material).get('vertexColors')
            if not colors or not len(group.triangles):
                continue

            chunk = int(group.name.rpartition('_')[2])
            if isinstance(colors[0], dict):
                colors = next((entry['shading'] for entry in colors if entry['chunkIndex'] == chunk), None)
                if colors is None:
                    continue

            vertices = np.unique(group.triangles)
            column = (columns[vertices] - chunk % 16 * 16) % 256
            row = (rows[vertices] - chunk // 16 * 16) % 256
            index = row // 2 * 17 + np.where(row % 2, 9, 0) + column // 2

            # stored as BGRA, where half of the maximum leaves the terrain as it is.
            values = np.array(colors, dtype=np.int64)[index]
            values = np.stack([values >> shift & 0xFF for shift in (8, 16, 24)], axis=1)
            is_shaded = is_shaded or np.abs(values - 127.5).max() > 1
            shading[vertices] = materials.linear_colors(values / 127.5)

        return shading if is_shaded else None

    def _split_alpha_maps(self, obj, textures, base_dir):
        """Terrain with a single alpha map for the entire tile, as if it was exported with one for each chunk.

        Each chunk has other textures, so they can't share a material either way.
        """
        groups, uvs = [], [uv.copy() for uv in obj.uvs]
        for group in obj.groups:
            info = self._terrain_info(base_dir, group.material)
            layers = info.get('layers')
            path = textures.get(group.material)
            if path is None or not layers or 'chunkIndex' not in layers[0] or not self.files.exists(path):
                groups.append(group)
                continue

            chunk = int(group.name)
            chunk_name = f'{group.material}_{chunk}'
            self._add_split_images(path, layers)
            textures = {**textures, chunk_name: _split_path(path, chunk)}
            self.terrain[os.path.join(base_dir, f'{chunk_name}.json')] = {'layers': [layer for layer in layers if layer['chunkIndex'] == chunk]}
            groups.append(replace(group, material=chunk_name))

            # vertices are on a grid with 16 steps for each chunk, and not shared with others.
            vertices = np.unique(group.triangles)
            corner = chunk % TILE_CHUNKS, TILE_CHUNKS - 1 - chunk // TILE_CHUNKS
            uvs[0][vertices] = np.rint((uvs[0][vertices] * TILE_CHUNKS - corner) * 16) / 16

        return replace(obj, groups=groups, uvs=uvs), textures

    def _add_split_images(self, path, layers):
        """Make the images of all chunks available to _image()."""
        if path in self.split_images:
            return

        self.split_images.add(path)

        # the first layer of a chunk covers what the others leave.
        chunks = {}
        for layer in layers:
            if layer['index'] > 0:
                chunks.setdefault((layer['index'] - 1) // 4, set()).add(layer['chunkIndex'])

        def get_path(path, index):
            return path if index == 0 else f'_{index}'.join(os.path.splitext(path))

        for index, indices in chunks.items():
            source = get_path(path, index)
            image = self._image(source)
            if image is None:
                continue

            for chunk, square in materials.split_image(image, TILE_CHUNKS, sorted(indices)).items():
                self.images[get_path(_split_path(path, chunk), index)] = square

            # only something from before this import can still use the complete one.
            del self.images[source]
            if not image.users:
                bpy.data.images.remove(image)

    def _terrain_material(self, name, textures, base_dir, has_shading):
        path = textures.get(name)
        if path is None:
            return None

        def create():
            layers = self._terrain_info(base_dir, name).get('layers') if self.settings.terrain_blending else None
            if not layers:
                # anything else than the last pixels would be a line between tiles.
                return materials.create_textured_material(name, self._image(path), self.settings, extension='EXTEND')

            if self.settings.simple_materials:
                self._warn_once('the ground has several textures, which simple materials can not have. Export it with baked textures instead')

            stem, suffix = os.path.splitext(path)
            alpha_maps = []
            for index in range((len(layers) - 1 + 3) // 4):
                image = self._image(path if index == 0 else f'{stem}_{index}{suffix}')
                if image is None:
                    break

                # the name of this color space depends on the OpenColorIO configuration.
                image.colorspace_settings.is_data = True
                alpha_maps.append(image)

            resolved = []
            for layer in layers:
                height = layer.get('heightFile')
                resolved.append((
                    self._image(_join(base_dir, layer['file'])) if layer.get('file') else None,
                    self._image(_join(base_dir, height)) if height and layer.get('heightScale') else None,
                    layer,
                ))

            return materials.create_terrain_material(name, alpha_maps, resolved, has_shading, self.settings)

        return self._cached(('terrain', path), create)

    def _import_foliage(self, path, base_dir, tile, root):
        info = self._read_json(path)
        if not info.get('effects'):
            return

        missing = set()

        def load_source(file):
            file = _join(base_dir, file)
            if file not in self.plants:
                model = self._placed_model(file, missing)
                # only used for its instances, so it is not in the scene itself.
                self.plants[file] = model and bpy.data.objects.new(model.name, model.mesh)

            return self.plants[file]

        foliage.scatter(tile, info, load_source, self._map_collection(root, 'Foliage'), self.space)

    def _import_liquid(self, path, tile, root):
        surfaces = {}
        for chunk in self._read_json(path).get('liquidChunks') or ():
            for instance in (chunk or {}).get('instances') or ():
                if instance and instance['width'] > 0 and instance['height'] > 0 and instance.get('worldPosition'):
                    positions, triangles = _liquid_surface(instance)
                    surface = self.space.from_map(positions), triangles, _liquid_uv(positions)
                    key = instance.get('liquidType', 2), instance.get('category')
                    surfaces.setdefault(key, []).append(surface)

        if not surfaces:
            return

        collection = self._map_collection(root, 'Liquids')
        for (liquid_type, category), pieces in surfaces.items():
            mesh, _ = self._liquid_mesh(f'Liquid_Type_{liquid_type}', liquid_type, category, pieces)
            obj = bpy.data.objects.new(mesh.name, mesh)
            obj.parent = tile
            collection.objects.link(obj)

    def _read_wmo_liquids(self, name, meta):
        surfaces = {}
        for group in meta.get('groups') or ():
            liquid = (group or {}).get('liquid')
            if not liquid or not group.get('enabled', True):
                continue

            positions, triangles = _wmo_liquid_surface(liquid)
            if len(triangles):
                surface = self.space.positions(positions), triangles, _liquid_uv(positions)
                surfaces.setdefault((liquid.get('typeID', 13), liquid.get('category')), []).append(surface)

        placements = []
        for (liquid_type, category), pieces in surfaces.items():
            liquid_name = f'{name}_Liquid_{liquid_type}'
            mesh, used = self._liquid_mesh(liquid_name, liquid_type, category, pieces)
            placements.append(Placement(Model(liquid_name, mesh, used, []), Matrix.Identity(4)))

        return placements

    def _liquid_mesh(self, name, liquid_type, category, pieces):
        """Join surfaces, given as (positions, triangles, uvs), of the same type of liquid."""
        offsets = np.cumsum([0] + [len(positions) for positions, _, _ in pieces[:-1]])
        positions = np.concatenate([p for p, _, _ in pieces])
        triangles = np.concatenate([t + offset for (_, t, _), offset in zip(pieces, offsets)])

        # textures repeat, so they still fit to those of other tiles without the whole part of the numbers.
        uvs = np.concatenate([uv for _, _, uv in pieces])
        uvs -= np.floor(uvs.min(axis=0))
        material = materials.liquid_material(liquid_type, category) if self.settings.import_textures else None

        mesh, used = build_mesh(name, positions, None, [uvs], [(triangles, material)])
        mesh.shade_smooth()
        return mesh, used

    # -- models with a skeleton -----------------------------------------------

    def _import_gltf(self, path):
        gltf = Gltf(path, self.files.read(path))
        if not gltf.is_wow_export:
            bpy.ops.import_scene.gltf(filepath=path)
            return bpy.context.view_layer.objects.active

        return self._create_scene(read_gltf_scene(gltf), path)

    def _create_scene(self, scene, path):
        settings = self.settings
        name = os.path.splitext(os.path.basename(path))[0]
        collection = self._child_collection(self.collection, name)
        skeleton = rig.create_rig(scene.bones, name, collection) if scene.bones else None
        with_animations = skeleton is not None and settings.import_animations
        tracks = _surface_tracks(scene.tracks, skeleton if with_animations and not settings.simple_materials else None)

        images = {}

        def load(index):
            if index not in images:
                image = scene.images[index]
                images[index] = self._image(image.path) if image.data is None else materials.embedded_image(
                    _display_name(image.name), bytes(image.data))

            return images[index]

        # geosets which share their vertices can be joined; equipment brings its own.
        batches = {}
        meshes = [mesh for mesh in scene.meshes if not self._is_mesh_left_out(mesh, tracks)]
        if scene.meshes and not meshes:
            self.warn('everything in this model is an effect, so nothing is left of it with simple materials')

        layered = {}
        if settings.simple_materials:
            meshes = [part for mesh in meshes for part in self._split_layers(scene, mesh, layered)]

        for mesh in meshes:
            name_key = mesh.name if settings.separate_geosets and not scene.skins else None
            batches.setdefault((name_key, mesh.vertices), []).append(mesh)

        root = skeleton.object if skeleton else None
        for (_, index), meshes in batches.items():
            vertices = scene.vertices[index]
            if settings.simple_materials:
                self.left_out['uv_maps'] += max(len(vertices.uvs), 1) - 1
                self.left_out['vertex_colors'] += sum(values is not None for values in (vertices.glow, vertices.light, vertices.blend))
                vertices = layered.get(index, simple.LayeredVertices(vertices)).apply(glow=None, light=None, blend=None)

            if scene.skins:
                obj, used = self._skins_object(scene, path, name, vertices, meshes, collection, load, tracks)
            else:
                obj, used = self._model_object(scene, path, name, vertices, meshes, collection, load, tracks)

            obj.parent = root
            root = root or obj

            if skeleton and vertices.joints is not None:
                rig.skin_object(obj, skeleton, vertices.joints[used], vertices.weights[used])
            elif skeleton and vertices.bone is not None:
                rig.attach_object(obj, skeleton, vertices.bone, vertices.position)

        if skeleton and scene.attachments and settings.import_attachments:
            rig.create_attachment_points(skeleton, scene.attachments, self._child_collection(collection, 'Attachment Points'))

        if settings.import_billboards and any(bone.billboard for bone in scene.bones):
            rig.create_billboards(skeleton, scene.bones, name, collection, scene.front)

        if skeleton and scene.emitters and settings.import_particles:
            rig.create_particle_emitters(
                skeleton, scene.emitters, self._child_collection(collection, 'Particle Emitters'),
                load if settings.import_textures else lambda index: None)

        if scene.cameras and settings.import_cameras:
            self._create_cameras(scene.cameras, root, self._child_collection(collection, 'Cameras'))

        if with_animations:
            actions = rig.create_actions(scene, skeleton, name, self.fps, settings.import_events)
            active = rig.default_action(actions)
            if active is not None:
                rig.assign_action(skeleton.object, active)

        if root is not None:
            # the size of creatures, which is not part of the model.
            root.scale = (scene.scale,) * 3
            Space(scene.units, scene.front).mark(root)
            self.objects.append(root)
            self._import_collision(path, name, root, collection)

        return root

    def _create_cameras(self, cameras, root, collection):
        for info in cameras:
            camera = bpy.data.cameras.new(info.name)
            # the height is what matters, as the scene does not have to be square.
            camera.sensor_fit = 'VERTICAL'
            camera.angle_y = info.fov
            # what is far away is not hidden, as that is likely the background of the user.
            camera.clip_start = min(info.near, camera.clip_start)
            camera.clip_end = max(info.far, camera.clip_end)

            obj = bpy.data.objects.new(info.name, camera)
            obj.location = to_z_up(np.array([info.position], dtype=np.float32))[0].tolist()
            # cameras look along the same axis in Blender, only the world is different.
            x, y, z, w = info.rotation
            obj.rotation_mode = 'QUATERNION'
            obj.rotation_quaternion = Quaternion((1.0, 0.0, 0.0), radians(90)) @ Quaternion((w, x, y, z))
            obj.parent = root
            collection.objects.link(obj)

    def _skins_object(self, scene, path, name, vertices, meshes, collection, load, tracks):
        """An object with a menu to choose between skins, which can each have other materials and geosets."""
        geosets = [
            skins.Geoset(mesh.name, mesh.triangles, {
                skin: self._model_material(scene, path, mesh, load, tracks, skin)
                for skin, images in enumerate(mesh.skins) if images is not None
            })
            for mesh in meshes
        ]
        names, selected = scene.skins['skins'], scene.skins['selected']
        mesh, used = skins.build_skinned_mesh(
            name, to_z_up(vertices.positions), to_z_up(vertices.normals), _flip_uvs(vertices.uvs), geosets, len(names), selected)
        obj = bpy.data.objects.new(name, mesh)
        collection.objects.link(obj)
        skins.add_modifier(obj, names, selected)
        return obj, used

    def _model_object(self, scene, path, name, vertices, meshes, collection, load, tracks):
        if len(meshes) == 1:
            name = meshes[0].name

        attributes = {}
        if vertices.glow is not None:
            attributes[materials.GLOW_ATTRIBUTE] = vertices.glow

        if vertices.light is not None and self.settings.vertex_colors:
            attributes[materials.LIGHT_ATTRIBUTE] = materials.linear_colors(vertices.light)

        if vertices.blend is not None:
            attributes[materials.BLEND_ATTRIBUTE] = vertices.blend

        parts = [(mesh.triangles, self._model_material(scene, path, mesh, load, tracks)) for mesh in meshes]
        mesh, used = build_mesh(
            name, to_z_up(vertices.positions), to_z_up(vertices.normals), _flip_uvs(vertices.uvs), parts, attributes)
        obj = bpy.data.objects.new(name, mesh)
        collection.objects.link(obj)

        if self.settings.geoset_groups:
            add_vertex_groups(obj, used, [(mesh.name, mesh.triangles) for mesh in meshes])

        return obj, used

    def _split_layers(self, scene, mesh, layered):
        """Get a surface of a building as one for each of the materials it is painted with.

        layered has the LayeredVertices for each index of vertices, which this adds to.
        """
        state, vertices = mesh.building_state, scene.vertices[mesh.vertices]
        images = (state or {}).get('layers') or ()
        has_layer = [image >= 0 and index < len(vertices.uvs) for index, image in enumerate(images)]
        if vertices.blend is None or not any(has_layer):
            return [mesh]

        self._count_left_out('material_layers', tuple(images))
        copies = layered.setdefault(mesh.vertices, simple.LayeredVertices(vertices))
        weights = simple.layer_weights(vertices.blend, has_layer)
        # the first materials are those of the images, in the same order.
        return [
            replace(mesh, triangles=copies.use_layer(triangles, layer), material=images[layer], building_state={
                **state, 'shader': 0, 'images': [images[layer], -1, -1], 'layers': None})
            for layer, triangles in simple.split_layers(mesh.triangles, weights)
        ]

    def _is_mesh_left_out(self, mesh, tracks):
        if mesh.state:
            opacity = [tracks[index] for index in mesh.state.get('opacity', ())]
            return self._is_left_out(simple.is_model_effect(mesh.state['blend']), opacity, mesh.triangles)

        state = mesh.building_state
        return bool(state) and self._is_left_out(simple.is_building_effect(state['shader'], state['blend']), (), mesh.triangles)

    def _model_material(self, scene, path, mesh, load, tracks, skin=None):
        """skin is the index of one, if there are several."""
        if not self.settings.import_textures or not scene.materials:
            return None

        base = scene.materials[mesh.material]
        state = mesh.state
        if state:
            sources = _sources(state['images'] if skin is None else mesh.skins[skin])
            # meshes without a texture still refer to some material.
            name = 'Untextured'
            if sources and sources[0] is not None:
                # the first materials are those of the images, in the same order.
                name = base.name if skin is None else scene.materials[sources[0]].name

            layers = [_model_layer(state, sources, tracks)]
            for layer in state.get('layers', ()):
                layers.append(_model_layer(layer, _sources(layer['images'] if skin is None else layer['skinImages'][skin]), tracks))

            return self._m2_material(name, load, layers)

        state = mesh.building_state
        vertices = scene.vertices[mesh.vertices]
        if state and state.get('layers') and not self.settings.simple_materials:
            layers, heights = _sources(state['layers']), _sources(state['heights'])
            has_light = vertices.light is not None and self.settings.vertex_colors
            return self._cached(('wmo20', path, tuple(layers), tuple(heights), has_light), lambda: materials.create_wmo_blend_material(
                base.name, *([None if i is None else load(i) for i in images] for images in (layers, heights)), has_light, self.settings))

        if state and state['images'][0] >= 0 and state['shader'] != materials.LAYERED_SHADER:
            sources = _sources(state['images'])
            surface = materials.WMOSurface(
                state['shader'], state['blend'], state['flags'], state['nightColor'],
                len(vertices.uvs) > 1, vertices.glow is not None, vertices.light is not None and self.settings.vertex_colors)
            if self.settings.simple_materials:
                if simple.has_extras(surface.shader):
                    self._count_left_out('material_layers', (base.name, surface.shader))

                surface = simple.simplify_building_surface(surface)

            return self._cached(('wmo', base.name, tuple(sources), surface), lambda: materials.create_wmo_material(
                base.name, [None if i is None else load(i) for i in sources], surface, self.settings))

        # exported by a version of wow.export which did not write how the game renders it.
        return self._cached(('model', path, mesh.material), lambda: materials.create_textured_material(
            base.name, None if base.image is None else load(base.image), self.settings, base.blend, key_threshold=base.threshold))


def _all_uvs(obj, meta):
    """UV layers of a model. OBJ files only have the first by default, so others which it needs are part of the metadata."""
    data = meta.get('vertexData') or {}
    if len(obj.uvs) != 1 or data.get('vertices') != len(obj.positions):
        return obj.uvs

    further = takewhile(bool, map(data.get, ('uv', 'uv3', 'uv4')))
    return [*obj.uvs, *(np.frombuffer(b64decode(uv), dtype=np.float32).reshape(-1, 2) for uv in further)]


def _sources(images):
    return [index if index >= 0 else None for index in images]


def _flip_uvs(uvs):
    """The origin of textures is at the top in the game, and at the bottom in Blender."""
    return [np.column_stack((uv[:, 0], 1.0 - uv[:, 1])) for uv in uvs]


def _model_layer(info, sources, tracks):
    return materials.M2Surface(
        textures=sources, blend=info['blend'], flags=info['flags'], shader=info['shader'],
        texture_count=info['textureCount'], transforms=info.get('transforms', []),
        tint=tracks[info['tint']] if 'tint' in info else None,
        opacity=[tracks[index] for index in info.get('opacity', ())],
        glow=tracks[info['glow']] if 'glow' in info else None,
        fades=[None if index is None else tracks[index] for index in info.get('fades', ())],
    )


def _create_track(value, times=(), values=(), step=False, source=()):
    if isinstance(value, (list, tuple)):
        value = materials.linear_color(value)
        values = [materials.linear_color(entry) for entry in values]

    return materials.Track(value, tuple(times), tuple(values), step, source)


def _surface_tracks(entries, skeleton):
    """Opacity and tint of surfaces. Those which are part of animations become properties of the rig."""
    tracks = []
    for index, track in enumerate(entries):
        loop = track.get('loop') or {'times': (), 'values': ()}
        source = ()
        if skeleton and 'animations' in track:
            source = skeleton.object, rig.add_surface_property(skeleton, index, track)

        step = track.get('interpolation') == 'STEP'
        tracks.append(_create_track(track['value'], [time * 1000 for time in loop['times']], loop['values'], step, source))

    return tracks


# the weights of these texture units are only for their textures, and do not fade the surface itself.
_UNIT_FLAG_KEEP_OPACITY = 0x40


def _meta_tracks(meta, unit):
    """Tint, opacity and strength of textures from the metadata of an OBJ, which look like the Stand animation."""
    stand = meta.get('standAnimation', 0)

    def read(track, convert, get_still_value=max):
        # those which loop on their own, or never change, only have one timeline.
        index = stand if track and stand < len(track['timestamps']) else 0
        if not track or not track['timestamps'] or not track['timestamps'][index]:
            return None

        times, values = track['timestamps'][index], [convert(value) for value in track['values'][index]]
        if track['globalSeq'] == 0xFFFF or all(value == values[0] for value in values):
            # some surfaces fade in at first, so without animations these are as visible as they get.
            times, values = (), [get_still_value(values)]
            if values[0] in (1.0, [1.0, 1.0, 1.0]):
                return None

        return _create_track(values[0], times, values if times else (), track['interpolation'] == 0)

    def find(table, index):
        return table[index] if index < len(table) else None

    def opacity(value):
        return min(max(value / 0x7FFF, 0.0), 1.0)

    def first(values):
        return values[0]

    def weight(texture):
        index = find(meta.get('transparencyLookup', ()), unit.get('textureWeightComboIndex', 0xFFFF) + texture)
        return find(meta.get('textureWeights', ()), 0xFFFF if index is None else index)

    color = find(meta.get('colors', ()), unit.get('colorIndex', 0xFFFF)) or {}
    faded = [read(color.get('alpha'), opacity)]
    if not unit.get('flags', 0) & _UNIT_FLAG_KEEP_OPACITY:
        faded.append(read(weight(0), opacity))

    texture = materials.weighted_texture(unit['shaderID'], unit['textureCount'])
    glow = None if texture is None else read(weight(texture), opacity)

    fades = []
    if materials.is_crossfade(unit['shaderID'], unit['textureCount']):
        fades = [read(weight(index), opacity, first) for index in (1, 2)]

    return read(color.get('color'), list, first), [track for track in faded if track], glow, fades


def _split_path(path, chunk):
    """What stands for the part of an alpha map which a chunk has, as there is no file for it."""
    return os.path.join(path, f'{chunk}.png')


def _join(base_dir, path):
    return os.path.normpath(os.path.join(base_dir, path.replace('\\', '/')))


def _display_name(name):
    return name.removeprefix('mat_')


def _number(value):
    return float(value) if value else 0.0


def _scale(row):
    return _number(row.get('ScaleFactor')) or 1.0


def _placement_matrix(row, space):
    """ADT placements are relative to the corner of the map, with degrees for angles."""
    location = space.location_on_map((
        MAP_HALF - _number(row['PositionX']),
        _number(row['PositionZ']) - MAP_HALF,
        _number(row['PositionY']),
    ))
    pitch = radians(_number(row['RotationZ']))
    roll = radians(_number(row['RotationX']))
    yaw = radians(90 + _number(row['RotationY']))
    scale = Matrix.Scale(_scale(row), 4)

    return Matrix.Translation(location) @ Euler((pitch, roll, yaw)).to_matrix().to_4x4() @ scale


def _game_object_matrix(row, space):
    """Game objects use world coordinates and a quaternion."""
    location = space.location_on_map((_number(row['PositionY']), -_number(row['PositionX']), _number(row['PositionZ'])))
    rotation = Quaternion([_number(row[f'Rotation{axis}']) for axis in 'WXYZ'])
    return Matrix.Translation(location) @ _WORLD_YAW @ rotation.to_matrix().to_4x4() @ Matrix.Scale(_scale(row), 4)


def _wmo_material_indexes(meta, groups):
    """Index into meta['materials'] for each OBJ group."""
    batches = [
        batch['possibleBox2'][2] if batch['flags'] & 2 else batch['materialID']
        for group in meta.get('groups', ()) if group.get('enabled', True)
        for batch in group.get('renderBatches') or ()
    ]
    if len(batches) == len(groups):
        return batches

    # groups were exported separately, so go by the name of the first texture.
    names = {t['fileDataID']: t.get('mtlName') for t in meta.get('textures', ())}
    by_name = {}
    for index, material in enumerate(meta.get('materials', ())):
        texture = material.get('texture2' if material.get('shader') == 23 else 'texture1')
        by_name.setdefault(names.get(texture), index)

    return [by_name.get(group.material) for group in groups]


def _liquid_surface(instance):
    width, height = instance['width'], instance['height']
    x, y = np.meshgrid(np.arange(width + 1), np.arange(height + 1))
    count = x.size

    world_x, world_height, world_z = instance['worldPosition']
    positions = np.empty((count, 3), dtype=np.float64)
    positions[:, 0] = world_x - (x.ravel() - width / 2) * LIQUID_UNIT
    positions[:, 1] = -(world_z - (y.ravel() - height / 2) * LIQUID_UNIT)

    heights = (instance.get('vertexData') or {}).get('height') or []
    positions[:, 2] = (instance.get('minHeightLevel', 0) + instance.get('maxHeightLevel', 0)) / 2 if heights else world_height
    heights = heights[:count]
    positions[:len(heights), 2] = heights

    corner = (y[:-1, :-1] * (width + 1) + x[:-1, :-1]).ravel()
    bitmap = instance.get('bitmap')
    if bitmap:
        bits = np.unpackbits(np.array(bitmap, dtype=np.uint8), bitorder='little')
        # tiles past the end of the bitmap are visible.
        visible = np.ones(len(corner), dtype=bool)
        visible[:len(bits)] = bits[:len(corner)].astype(bool)
        corner = corner[visible]

    return positions, _grid_triangles(corner, width + 1)


def _wmo_liquid_surface(liquid):
    """Liquid of a WMO group, which uses the same coordinates as the WMO itself."""
    columns, rows = liquid['vertX'], liquid['vertY']
    x, y = np.meshgrid(np.arange(columns), np.arange(rows))

    positions = np.empty((x.size, 3), dtype=np.float32)
    positions[:, 0] = liquid['corner'][0] + x.ravel() * LIQUID_UNIT
    positions[:, 1] = liquid['corner'][1] + y.ravel() * LIQUID_UNIT
    positions[:, 2] = [vertex['height'] for vertex in liquid['vertices']]

    tiles = np.array(liquid['tiles'], dtype=np.uint8)
    corner = (y[:-1, :-1] * columns + x[:-1, :-1]).ravel()
    return positions, _grid_triangles(corner[(tiles & 0xF) != 0xF], columns)


def _liquid_uv(positions):
    return positions[:, :2] * LIQUID_TEXTURE_SCALE


def _grid_triangles(corner, row):
    """Two triangles for each tile, given the index of its first vertex and the vertices per row."""
    first = np.stack((corner, corner + 1, corner + row + 1), axis=1)
    second = np.stack((corner, corner + row + 1, corner + row), axis=1)
    return np.concatenate((first, second)).astype(np.int32)
