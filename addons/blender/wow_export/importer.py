# SPDX-FileCopyrightText: 2026 Tzeentchnet
# SPDX-License-Identifier: GPL-2.0-or-later
"""Turns files exported by wow.export into Blender objects."""

import csv
import io
import json
import os
from base64 import b64decode
from dataclasses import dataclass, field, fields, replace
from math import radians

import bpy
import numpy as np
from mathutils import Euler, Matrix, Quaternion

from . import foliage, materials, rig, skins
from .files import DiskFiles
from .geometry import add_vertex_groups, build_mesh, to_z_up
from .gltf_reader import Gltf
from .obj_reader import EmptyObjError, ObjError, read_mtl, read_obj

MAP_HALF = 51200 / 3
LIQUID_UNIT = 33.33333 / 8
TERRAIN_UNIT = 1600 / 3 / 256  # half of the distance between vertices

_GLTF_BLEND = {'MASK': materials.Blend.ALPHA_KEY, 'BLEND': materials.Blend.ALPHA}

_WORLD_YAW = Matrix.Rotation(radians(-90), 4, 'Z')


@dataclass
class ImportSettings:
    import_textures: bool = True
    pack_textures: bool = False
    use_alpha: bool = True
    emissive_materials: bool = True
    uv_animations: bool = True
    vertex_colors: bool = True
    terrain_blending: bool = True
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

    @classmethod
    def from_operator(cls, operator):
        return cls(**{f.name: getattr(operator, f.name) for f in fields(cls)})


@dataclass
class Placement:
    model: 'Model'
    matrix: Matrix
    set_name: str = ''


@dataclass
class Model:
    """An imported OBJ which can be placed any number of times, sharing its data."""
    name: str
    mesh: bpy.types.Mesh
    used: np.ndarray
    groups: list
    children: list = field(default_factory=list)


def collision_path(path):
    """Where the collision of a model is exported to."""
    return os.path.splitext(path)[0] + '.phys.obj'


class Importer:
    """State shared by everything imported in one go, so repeats are only loaded once."""

    def __init__(self, settings, collection=None, files=None):
        self.settings = settings
        self.files = files or DiskFiles()
        self.collection = collection or bpy.context.collection
        self.models = {}
        self.materials = {}
        self.images = {}
        self.plants = {}
        self.terrain = {}
        self.placed_ids = set()
        self.warnings = []
        self.objects = []

        render = bpy.context.scene.render
        self.fps = render.fps / render.fps_base

    def warn(self, message):
        print(f'[wow.export] {message}')
        self.warnings.append(message)

    def import_file(self, path):
        extension = os.path.splitext(path)[1].lower()
        if extension in {'.gltf', '.glb'}:
            return self._import_gltf(path)

        if extension != '.obj':
            raise ValueError(f'unsupported file type: {extension}')

        if os.path.basename(path).startswith('adt_'):
            return self._import_adt(path)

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

    def _place(self, model, matrix, parent, collection, by_set=False):
        obj = bpy.data.objects.new(model.name, model.mesh)
        obj.parent = parent
        obj.matrix_basis = matrix
        collection.objects.link(obj)
        self.objects.append(obj)

        if self.settings.geoset_groups and model.groups:
            if model.mesh.users == 1:
                add_vertex_groups(obj, model.used, model.groups)
            else:
                # the weights live in the shared mesh, only the names are per object.
                for name, triangles in model.groups:
                    if len(triangles):
                        obj.vertex_groups.new(name=name)

        sets = {}
        for child in model.children:
            target = collection
            if by_set and child.set_name:
                if child.set_name not in sets:
                    sets[child.set_name] = self._child_collection(collection, child.set_name)

                target = sets[child.set_name]

            self._place(child.model, child.matrix, obj, target)

        return obj

    def _import_collision(self, model_path, name, root, collection):
        path = collision_path(model_path)
        if not self.settings.import_collision or not self.files.exists(path):
            return

        try:
            source = read_obj(self.files.read(path))
        except EmptyObjError:
            return
        except ValueError as error:
            self.warn(f'could not read {os.path.basename(path)}: {error}')
            return

        name = f'{name}_Collision'
        parts = [(group.triangles, None) for group in source.groups]
        mesh, used = build_mesh(name, to_z_up(source.positions), None, (), parts)
        mesh.materials.clear()

        obj = bpy.data.objects.new(name, mesh)
        obj.parent = root
        obj.display_type = 'WIRE'
        obj.hide_render = True
        collection.objects.link(obj)

        if self.settings.geoset_groups:
            add_vertex_groups(obj, used, [(group.name, group.triangles) for group in source.groups])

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
            group_materials = self._group_materials(name, obj.groups, meta, textures, base_dir, len(uvs) > 1, attributes)

        positions = to_z_up(obj.positions)
        normals = None if obj.normals is None else to_z_up(obj.normals)
        csv_path = os.path.splitext(path)[0] + '_ModelPlacementInformation.csv'
        has_doodads = not name.startswith('adt_') and self.files.exists(csv_path)

        # the groups of WMOs are not geosets, those are for each material.
        batches = {name: list(zip(obj.groups, group_materials))}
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
        model.children = [Placement(geoset, Matrix.Identity(4)) for geoset in models[1:]]

        if self.settings.import_wmo_sets and has_doodads:
            model.children.extend(self._read_doodads(csv_path, base_dir))

        if self.settings.import_liquid and meta.get('fileType') == 'wmo':
            model.children.extend(self._read_wmo_liquids(name, meta))

        return model

    def _vertex_data(self, name, meta, obj, base_dir):
        """All UV layers used by materials, and further attributes for them by name.

        OBJ files only have the first UV layer by default, so the second is part of the metadata.
        """
        uvs, attributes = obj.uvs, {}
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

        if len(uvs) == 1 and data.get('uv'):
            uvs = [*uvs, np.frombuffer(b64decode(data['uv']), dtype=np.float32).reshape(-1, 2)]

        if data.get('strength'):
            attributes[materials.GLOW_ATTRIBUTE] = np.frombuffer(b64decode(data['strength']), dtype=np.uint8).astype(np.float32) / 255

        if data.get('light') and self.settings.vertex_colors:
            light = np.frombuffer(b64decode(data['light']), dtype=np.uint8).reshape(-1, 3)
            attributes[materials.LIGHT_ATTRIBUTE] = materials.linear_colors(light / 127.5)

        return uvs, attributes

    def _group_materials(self, model_name, groups, meta, textures, base_dir, has_second_uv, attributes):
        kind = meta.get('fileType')

        if model_name.startswith('adt_'):
            extension = 'EXTEND' if any(len(m.split('_')) == 4 for m in textures) else 'CLIP'
            has_shading = materials.SHADING_ATTRIBUTE in attributes
            return [self._terrain_material(group.material, textures, base_dir, extension, has_shading) for group in groups]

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
                else:
                    result.append(self._m2_material_from_meta(group.material or model_name, meta, found, fallback, base_dir))

            return result

        if kind == 'wmo':
            indexes = _wmo_material_indexes(meta, groups)
            return [
                self._wmo_material(g.material, textures.get(g.material), meta, i, base_dir, has_second_uv, attributes)
                for g, i in zip(groups, indexes)
            ]

        return [self._textured_material(group.material, textures.get(group.material)) for group in groups]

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

    def _m2_material_from_meta(self, name, meta, units, fallback, base_dir):
        layers = [self._m2_layer_from_meta(meta, unit, fallback if index == 0 else None, base_dir) for index, unit in enumerate(units)]
        return self._m2_material(name, self._image, layers)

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

        if info.get('pixelShader') == 20:
            def create():
                diffuse = [image(info.get(slot, 0)) for slot in ('texture2', 'texture3', 'color3', 'flags3')]
                heights = [image(file_id) for file_id in (list(info.get('runtimeData', ())) + [0] * 4)[:4]]
                return materials.create_wmo_blend_material(_display_name(name or 'WMO'), diffuse, heights, has_light, self.settings)

            slots = tuple(info.get(slot, 0) for slot in ('texture2', 'texture3', 'color3', 'flags3'))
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
            matrix = Matrix.LocRotScale(position, rotation, (_scale(row),) * 3)
            placements.append(Placement(model, matrix, row.get('DoodadSet') or ''))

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

        root = self._child_collection(self.collection, name)
        tile = self._place(self._load_model(path), Matrix.Identity(4), None, root)

        if settings.import_liquid:
            self._import_liquid(os.path.join(base_dir, name.replace('adt_', 'liquid_', 1) + '.json'), tile, root)

        if settings.import_foliage:
            self._import_foliage(os.path.join(base_dir, name.replace('adt_', 'foliage_', 1) + '.json'), base_dir, tile, root)

        csv_path = os.path.join(base_dir, name + '_ModelPlacementInformation.csv')
        if not self.files.exists(csv_path):
            return tile

        enabled = {
            'm2': ('Doodads', settings.import_m2),
            'wmo': ('WMOs', settings.import_wmo),
            'gobj': ('GameObjects', settings.import_gobj),
        }
        collections = {}
        missing = set()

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
            if kind not in collections:
                collections[kind] = self._child_collection(root, label)

            matrix = _game_object_matrix(row) if kind == 'gobj' else _placement_matrix(row)
            self._place(model, matrix, tile, collections[kind])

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
        columns, rows = np.rint((MAP_HALF - obj.positions[:, (0, 2)]) / TERRAIN_UNIT).astype(np.int64).T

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

    def _terrain_material(self, name, textures, base_dir, extension, has_shading):
        path = textures.get(name)
        if path is None:
            return None

        def create():
            layers = self._terrain_info(base_dir, name).get('layers') if self.settings.terrain_blending else None
            if not layers:
                return materials.create_textured_material(name, self._image(path), self.settings, extension=extension)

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

        foliage.scatter(tile, info, load_source, self._child_collection(root, 'Foliage'))

    def _import_liquid(self, path, tile, root):
        surfaces = {}
        for chunk in self._read_json(path).get('liquidChunks') or ():
            for instance in (chunk or {}).get('instances') or ():
                if instance and instance['width'] > 0 and instance['height'] > 0 and instance.get('worldPosition'):
                    surface = _liquid_surface(instance)
                    key = instance.get('liquidType', 2), instance.get('category')
                    surfaces.setdefault(key, []).append(surface)

        if not surfaces:
            return

        collection = self._child_collection(root, 'Liquids')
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

            surface = _wmo_liquid_surface(liquid)
            if len(surface[1]):
                surfaces.setdefault((liquid.get('typeID', 13), liquid.get('category')), []).append(surface)

        placements = []
        for (liquid_type, category), pieces in surfaces.items():
            liquid_name = f'{name}_Liquid_{liquid_type}'
            mesh, used = self._liquid_mesh(liquid_name, liquid_type, category, pieces)
            placements.append(Placement(Model(liquid_name, mesh, used, []), Matrix.Identity(4)))

        return placements

    def _liquid_mesh(self, name, liquid_type, category, pieces):
        """Join surfaces, given as (positions, triangles), of the same type of liquid."""
        offsets = np.cumsum([0] + [len(positions) for positions, _ in pieces[:-1]])
        positions = np.concatenate([p for p, _ in pieces])
        triangles = np.concatenate([t + offset for (_, t), offset in zip(pieces, offsets)])
        material = materials.liquid_material(liquid_type, category) if self.settings.import_textures else None

        mesh, used = build_mesh(name, positions, None, (), [(triangles, material)])
        mesh.shade_smooth()
        return mesh, used

    # -- glTF ----------------------------------------------------------------

    def _import_gltf(self, path):
        gltf = Gltf(path, self.files.read(path))
        if not gltf.is_wow_export:
            bpy.ops.import_scene.gltf(filepath=path)
            return bpy.context.view_layer.objects.active

        name = os.path.splitext(os.path.basename(path))[0]
        collection = self._child_collection(self.collection, name)
        skeleton = rig.create_rig(gltf, name, collection) if gltf.json.get('skins') else None
        with_animations = skeleton is not None and self.settings.import_animations
        tracks = _gltf_tracks(gltf, skeleton if with_animations else None)

        images = {}

        def load(index):
            if index not in images:
                file_path, data = gltf.image(index)
                images[index] = self._image(file_path) if data is None else materials.embedded_image(
                    _image_name(gltf.json, index), data)

            return images[index]

        info = gltf.json.get('extras', {}).get('wow_export', {})
        skin_names = info.get('skins')

        # geosets of one model share their vertex data, so that identifies which
        # primitives can be joined; equipment brings its own.
        batches = {}
        for index, node in enumerate(gltf.json['nodes']):
            if 'mesh' not in node:
                continue

            mesh = gltf.json['meshes'][node['mesh']]
            primitive = mesh['primitives'][0]
            attributes = primitive['attributes']
            key = node['name'] if self.settings.separate_geosets and not skin_names else attributes['POSITION']
            joint = skeleton.attachments.get(index) if skeleton else None
            batch = batches.setdefault((key, joint), (attributes, 'skin' in node, []))
            triangles = gltf.accessor(primitive['indices']).reshape(-1, 3).astype(np.int32)
            if skin_names:
                batch[2].append(skins.Geoset(node['name'], triangles, self._skin_materials(gltf, path, mesh, primitive, load, tracks)))
            else:
                batch[2].append((node['name'], triangles, self._gltf_material(gltf, path, mesh, primitive, load, tracks)))

        root = skeleton.object if skeleton else None
        for (_, joint), (attributes, skinned, parts) in batches.items():
            if skin_names:
                obj, used = self._gltf_skins_object(gltf, name, attributes, parts, collection, skin_names, info['selected'])
            else:
                obj, used = self._gltf_object(gltf, name, attributes, parts, collection)

            obj.parent = root
            root = root or obj

            if skeleton and skinned:
                rig.skin_object(obj, skeleton, gltf.accessor(attributes['JOINTS_0'])[used], gltf.accessor(attributes['WEIGHTS_0'])[used])
            elif joint:
                rig.attach_object(obj, skeleton, *joint)

        if skeleton and skeleton.points and self.settings.import_attachments:
            rig.create_attachment_points(skeleton, self._child_collection(collection, 'Attachment Points'))

        if skeleton and skeleton.billboards and self.settings.import_billboards:
            rig.create_billboards(skeleton, name, collection)

        if skeleton and skeleton.emitters and self.settings.import_particles:
            rig.create_particle_emitters(
                skeleton, self._child_collection(collection, 'Particle Emitters'),
                load if self.settings.import_textures else lambda index: None)

        if gltf.json.get('cameras') and self.settings.import_cameras:
            self._import_cameras(gltf, root, self._child_collection(collection, 'Cameras'))

        if with_animations:
            actions = rig.create_actions(gltf, skeleton, name, self.fps, self.settings.import_events)
            active = rig.default_action(actions)
            if active is not None:
                rig.assign_action(skeleton.object, active)

        if root is not None:
            # the size of creatures, which is not part of the model.
            root.scale = gltf.json['nodes'][0].get('scale', (1.0, 1.0, 1.0))
            self.objects.append(root)
            self._import_collision(path, name, root, collection)

        return root

    def _import_cameras(self, gltf, root, collection):
        for node in gltf.json['nodes']:
            if 'camera' not in node:
                continue

            lens = gltf.json['cameras'][node['camera']]['perspective']
            camera = bpy.data.cameras.new(node['name'])
            # the height is what matters, as the scene does not have to be square.
            camera.sensor_fit = 'VERTICAL'
            camera.angle_y = lens['yfov']
            # what is far away is not hidden, as that is likely the background of the user.
            camera.clip_start = min(lens['znear'], camera.clip_start)
            camera.clip_end = max(lens['zfar'], camera.clip_end)

            obj = bpy.data.objects.new(node['name'], camera)
            obj.location = to_z_up(np.array([node['translation']], dtype=np.float32))[0].tolist()
            # cameras look along the same axis in glTF, only the world is different.
            x, y, z, w = node['rotation']
            obj.rotation_mode = 'QUATERNION'
            obj.rotation_quaternion = Quaternion((1.0, 0.0, 0.0), radians(90)) @ Quaternion((w, x, y, z))
            obj.parent = root
            collection.objects.link(obj)

    def _gltf_uvs(self, gltf, attributes):
        uvs = []
        while f'TEXCOORD_{len(uvs)}' in attributes:
            uv = gltf.accessor(attributes[f'TEXCOORD_{len(uvs)}']).copy()
            uv[:, 1] = 1.0 - uv[:, 1]
            uvs.append(uv)

        return uvs

    def _gltf_skins_object(self, gltf, name, attributes, geosets, collection, names, selected):
        mesh, used = skins.build_skinned_mesh(
            name,
            to_z_up(gltf.accessor(attributes['POSITION'])),
            to_z_up(gltf.accessor(attributes['NORMAL'])),
            self._gltf_uvs(gltf, attributes),
            geosets, len(names), selected,
        )
        obj = bpy.data.objects.new(name, mesh)
        collection.objects.link(obj)
        skins.add_modifier(obj, names, selected)
        return obj, used

    def _gltf_object(self, gltf, name, attributes, parts, collection):
        if len(parts) == 1:
            name = parts[0][0]

        further = {}
        if '_WOW_GLOW' in attributes:
            further[materials.GLOW_ATTRIBUTE] = gltf.accessor(attributes['_WOW_GLOW'])[:, 0]

        if '_WOW_LIGHT' in attributes and self.settings.vertex_colors:
            further[materials.LIGHT_ATTRIBUTE] = materials.linear_colors(gltf.accessor(attributes['_WOW_LIGHT']))

        mesh, used = build_mesh(
            name,
            to_z_up(gltf.accessor(attributes['POSITION'])),
            to_z_up(gltf.accessor(attributes['NORMAL'])),
            self._gltf_uvs(gltf, attributes),
            [(triangles, material) for _, triangles, material in parts],
            further,
        )
        obj = bpy.data.objects.new(name, mesh)
        collection.objects.link(obj)

        if self.settings.geoset_groups:
            add_vertex_groups(obj, used, [(part_name, triangles) for part_name, triangles, _ in parts])

        return obj, used

    def _skin_materials(self, gltf, path, mesh, primitive, load, tracks):
        """The material of a geoset for each of the skins that have it."""
        return {
            skin: self._gltf_material(gltf, path, mesh, primitive, load, tracks, skin)
            for skin, images in enumerate(mesh['extras']['wow_export_skins']) if images is not None
        }

    def _gltf_material(self, gltf, path, mesh, primitive, load, tracks, skin=None):
        """skin is the index of one, if there are several."""
        if not self.settings.import_textures or not gltf.json.get('materials'):
            return None

        base = gltf.json['materials'][primitive.get('material', 0)]
        info = mesh.get('extras', {}).get('wow_export')
        if info:
            images = info['images'] if skin is None else mesh['extras']['wow_export_skins'][skin]
            sources = [i if i >= 0 else None for i in images]
            # glTF meshes without a texture still have to reference some material.
            name = 'Untextured'
            if sources and sources[0] is not None:
                # the first materials are those of the images, in the same order.
                name = base['name'] if skin is None else gltf.json['materials'][sources[0]]['name']

            layers = [_gltf_layer(info, sources, tracks)]
            for layer in info.get('layers', ()):
                found = layer['images'] if skin is None else layer['skinImages'][skin]
                layers.append(_gltf_layer(layer, [i if i >= 0 else None for i in found], tracks))

            return self._m2_material(name, load, layers)

        info = mesh.get('extras', {}).get('wow_export_wmo')
        if info and info['images'][0] >= 0 and info['shader'] != 20:
            sources = [i if i >= 0 else None for i in info['images']]
            attributes = primitive['attributes']
            surface = materials.WMOSurface(
                info['shader'], info['blend'], info['flags'], info['nightColor'],
                'TEXCOORD_1' in attributes, '_WOW_GLOW' in attributes, '_WOW_LIGHT' in attributes and self.settings.vertex_colors)
            return self._cached(('wmo', base['name'], tuple(sources), surface), lambda: materials.create_wmo_material(
                base['name'], [None if i is None else load(i) for i in sources], surface, self.settings))

        # exported by a version of wow.export which did not write render state.
        texture = base.get('pbrMetallicRoughness', {}).get('baseColorTexture')
        image = None if texture is None else gltf.json['textures'][texture['index']]['source']
        return self._cached(('gltf', path, primitive.get('material', 0)), lambda: materials.create_textured_material(
            base['name'], None if image is None else load(image), self.settings,
            _GLTF_BLEND.get(base.get('alphaMode'), 0), key_threshold=base.get('alphaCutoff', 0.5)))


def _gltf_layer(info, sources, tracks):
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


def _gltf_tracks(gltf, skeleton):
    """Opacity and tint of surfaces. Those which are part of animations become properties of the rig."""
    tracks = []
    for index, track in enumerate(gltf.json.get('extras', {}).get('wow_export', {}).get('tracks', ())):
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


def _image_name(root, index):
    for material in root.get('materials', ()):
        texture = material.get('pbrMetallicRoughness', {}).get('baseColorTexture')
        if texture and root['textures'][texture['index']]['source'] == index:
            return _display_name(material['name'])

    return f'image_{index}'


def _join(base_dir, path):
    return os.path.normpath(os.path.join(base_dir, path.replace('\\', '/')))


def _display_name(name):
    return name.removeprefix('mat_')


def _number(value):
    return float(value) if value else 0.0


def _scale(row):
    return _number(row.get('ScaleFactor')) or 1.0


def _placement_matrix(row):
    """ADT placements are relative to the corner of the map, with degrees for angles."""
    location = (
        MAP_HALF - _number(row['PositionX']),
        _number(row['PositionZ']) - MAP_HALF,
        _number(row['PositionY']),
    )
    pitch = radians(_number(row['RotationZ']))
    roll = radians(_number(row['RotationX']))
    yaw = radians(90 + _number(row['RotationY']))
    scale = Matrix.Scale(_scale(row), 4)

    return Matrix.Translation(location) @ Euler((pitch, roll, yaw)).to_matrix().to_4x4() @ scale


def _game_object_matrix(row):
    """Game objects use world coordinates and a quaternion."""
    location = (_number(row['PositionY']), -_number(row['PositionX']), _number(row['PositionZ']))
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
    positions = np.empty((count, 3), dtype=np.float32)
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


def _grid_triangles(corner, row):
    """Two triangles for each tile, given the index of its first vertex and the vertices per row."""
    first = np.stack((corner, corner + 1, corner + row + 1), axis=1)
    second = np.stack((corner, corner + row + 1, corner + row), axis=1)
    return np.concatenate((first, second)).astype(np.int32)
