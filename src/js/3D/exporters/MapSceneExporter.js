/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const path = require('path');

const core = require('../../core');
const log = require('../../log');
const constants = require('../../constants');
const generics = require('../../generics');
const listfile = require('../../casc/listfile');
const recorder = require('../../export-recorder');
const staging = require('../../staging');
const ExportHelper = require('../../casc/export-helper');
const { get_liquid_category, get_wmo_liquid_type } = require('../../wow/LiquidTypes');
const { get_chosen_doodads } = require('../DoodadSets');
const { ExportSpace } = require('../ExportSpace');
const { get_tile_liquids, get_building_liquid } = require('../LiquidGeometry');
const { get_placement, quat_multiply } = require('../Transforms');
const { GLBSceneWriter, get_image_key, read_model } = require('../writers/GLBSceneWriter');
const M2Exporter = require('./M2Exporter');
const M3Exporter = require('./M3Exporter');
const WMOExporter = require('./WMOExporter');

/**
 * What ADTExporter has for .glb files of a map tile.
 * @typedef {object} MapTile
 * @property {string} id
 * @property {number[]} origin - Position in the game, which has already been subtracted from the terrain
 * @property {number[]} vertices
 * @property {number[]} normals
 * @property {number[]} uvs
 * @property {Array<{ name: string|number, indices: number[], texture?: string }>} meshes - Parts of the terrain
 * @property {object[]} chunks - ADTLoader.chunks
 * @property {Array<object|undefined>} liquids - By the index of their chunk
 * @property {object[]} doodads - ADTLoader.models
 * @property {object[]} buildings - ADTLoader.worldModels, with their file and doodad sets
 * @property {object[]} gameObjects - Rows of GameObjects.db2
 */

// Other settings than those of the user, as objects of maps do not move and have to share what they look like.
const SETTINGS = {
	exportMapFormat: 'GLB',
	exportSimpleMaterials: true,
	modelsExportAnimations: false,
	modelsExportAttachments: false,
	modelsExportCameras: false,
	modelsExportParticles: false,
	modelsExportCollision: false
};

// Textures stay in memory for other files of the same export, until there is this much.
const TEXTURE_LIMIT = 1024 * 1024 * 1024;

// The game has textures and shaders for liquids which move, these are only similar to them.
const LIQUID_MATERIALS = {
	water: { name: 'Water', color: [0.01, 0.07, 0.12, 0.7], roughness: 0.1 },
	ocean: { name: 'Ocean', color: [0, 0.03, 0.09, 0.8], roughness: 0.1 },
	magma: { name: 'Magma', color: [0.8, 0.1, 0.01, 1], roughness: 0.8, glow: [0.8, 0.1, 0.01] },
	slime: { name: 'Slime', color: [0.05, 0.3, 0.02, 0.85], roughness: 0.3 }
};

// Models have the axes [x, z, -y] of the game in files, but maps have [y, z, x], which is a quarter turn.
const MODEL_TO_MAP = [0, -Math.SQRT1_2, 0, Math.SQRT1_2];

/**
 * Get where a row of GameObjects.db2 is.
 * @param {{ Pos: number[], Rot: number[], Scale: number }} row
 * @returns {{ translation: number[], rotation: number[], scale: number }}
 */
const get_game_object_placement = ({ Pos: [x, y, z], Rot: [rx, ry, rz, rw], Scale }) => ({
	translation: [y, z, x],
	rotation: quat_multiply([ry, rz, rx, rw], MODEL_TO_MAP),
	scale: Scale ?? 1
});

/**
 * Get where a doodad is in its building.
 * @param {{ position: number[], rotation: number[], scale: number }} doodad
 * @returns {{ translation: number[], rotation: number[], scale: number }}
 */
const get_doodad_placement = ({ position: [x, y, z], rotation: [rx, ry, rz, rw], scale }) => ({
	translation: [x, z, -y],
	rotation: [rx, rz, -ry, rw],
	scale
});

/**
 * Get a part of a mesh, with only the vertices that it needs.
 * @param {{ vertices: ArrayLike<number>, normals: ArrayLike<number>, uvs?: ArrayLike<number> }} source
 * @param {number[]} indices
 * @returns {{ positions: number[], normals: number[], uvs?: number[], indices: number[] }}
 */
const get_part = (source, indices) => {
	const known = new Map();
	const part = { positions: [], normals: [], uvs: source.uvs && [], indices: [] };

	for (const index of indices) {
		if (!known.has(index)) {
			known.set(index, known.size);
			part.positions.push(source.vertices[index * 3], source.vertices[index * 3 + 1], source.vertices[index * 3 + 2]);
			part.uvs?.push(source.uvs[index * 2], source.uvs[index * 2 + 1]);

			// they are stored with 8 bits, which makes them slightly too long or short.
			const normal = [0, 1, 2].map(axis => source.normals[index * 3 + axis]);
			const length = Math.hypot(...normal);
			part.normals.push(...(length > 0 ? normal.map(value => value / length) : [0, 1, 0]));
		}

		part.indices.push(known.get(index));
	}

	return part;
};

/**
 * Puts everything that is in a single file together.
 */
class MapScene {
	/**
	 * @param {string} name
	 * @param {number[]} origin - Position in the game
	 * @param {ExportHelper} helper
	 * @param {{ files: Map<string, Buffer>, get_image: function(Buffer): Buffer }} source
	 */
	constructor(name, origin, helper, { files, get_image }) {
		this.origin = origin;
		this.helper = helper;
		this.files = files;
		this.get_image = get_image;
		this.space = ExportSpace.from_settings();

		// these have the same names as in .blend files.
		const extras = {
			...(!this.space.is_default && { wow_units: this.space.units, wow_front: this.space.front }),
			...(origin.some(value => value !== 0) && { wow_origin: origin })
		};

		this.writer = new GLBSceneWriter(name, Object.keys(extras).length > 0 ? extras : undefined);
		this.groups = new Map();
		this.models = new Map();
		this.liquids = new Map();
	}

	/**
	 * @param {MapTile} tile
	 */
	async add_tile(tile) {
		const { mapsIncludeWMO, mapsIncludeM2, mapsIncludeGameObjects, mapsIncludeLiquid } = core.config;
		this._add_terrain(tile);

		if (mapsIncludeLiquid)
			await this._add_liquids(tile);

		const add_objects = async (type, objects, add) => {
			for (const [i, object] of objects.entries()) {
				if (this.helper.isCancelled())
					return;

				// exporting a model has a progress of its own.
				this.helper.setCurrentTaskName('Tile ' + tile.id + ', ' + type);
				this.helper.setCurrentTaskMax(objects.length);
				this.helper.setCurrentTaskValue(i);
				await add(object);
			}
		};

		if (mapsIncludeWMO)
			await add_objects('buildings', tile.buildings, building => this._add_building(building));

		if (mapsIncludeM2)
			await add_objects('doodads', tile.doodads, ({ mmidEntry, uniqueId, position, rotation, scale }) => this._add_model('Doodads', mmidEntry, get_placement(position, rotation, scale), { wow_placement_id: uniqueId }));

		if (mapsIncludeGameObjects)
			await add_objects('game objects', tile.gameObjects, object => this._add_model('Game Objects', object.FileDataID, get_game_object_placement(object), { wow_game_object_id: object.ID }));
	}

	/**
	 * Get the object which others of the same kind belong to.
	 * @private
	 * @param {string} name
	 * @returns {number}
	 */
	_get_group(name) {
		if (!this.groups.has(name))
			this.groups.set(name, this.writer.add_node({ name }));

		return this.groups.get(name);
	}

	/**
	 * Add an object which is placed on the map.
	 * @private
	 * @param {string} name
	 * @param {number} parent
	 * @param {number|undefined} mesh
	 * @param {{ translation: number[], rotation?: number[], scale?: number }} placement - In yards, with Y pointing up
	 * @param {object} [extras]
	 * @returns {number}
	 */
	_add_placed(name, parent, mesh, { translation, rotation, scale }, extras) {
		const { space } = this;
		return this.writer.add_node({
			name,
			parent,
			mesh,
			translation: space.position(translation),
			rotation: rotation && space.rotation(rotation),
			scale,
			extras
		});
	}

	_from_origin([west, height, north]) {
		return [west - this.origin[1], height - this.origin[2], north - this.origin[0]];
	}

	/**
	 * Add a mesh which is not a model of the game.
	 * @private
	 * @param {string} name
	 * @param {{ positions: number[], normals: number[], uvs?: number[], indices: number[] }} geometry
	 * @param {{ material?: object, image?: object, is_clamped?: boolean }} surface
	 * @returns {number}
	 */
	_add_mesh(name, { positions, normals, uvs, indices }, surface) {
		return this.writer.add_mesh({
			name,
			positions: Float32Array.from(this.space.positions(positions)),
			normals: Float32Array.from(this.space.normals(normals)),
			uvs: uvs && Float32Array.from(uvs),
			parts: [{ indices, ...surface }]
		});
	}

	/**
	 * @private
	 * @param {MapTile} tile
	 */
	_add_terrain({ id, vertices, normals, uvs, meshes }) {
		// numbers in files are not exact this far away from the middle of the map, so the object has the distance.
		const corner = [vertices[0], 0, vertices[2]];
		const source = { vertices, normals, uvs };

		for (const [texture, parts] of Map.groupBy(meshes, mesh => mesh.texture)) {
			const indices = parts.flatMap(part => part.indices);
			if (indices.length === 0)
				continue;

			const data = this.files.get(texture && path.normalize(texture));
			const name = 'adt_' + (parts.length === 1 ? parts[0].name : id);
			const { positions, uvs, ...part } = get_part(source, indices);

			const mesh = this._add_mesh(name, {
				...part,
				positions: positions.map((value, i) => value - corner[i % 3]),
				uvs: data && uvs.map((value, i) => i % 2 === 0 ? value : 1 - value)
			}, data && {
				material: { name: path.basename(texture, '.png'), pbrMetallicRoughness: { metallicFactor: 0 } },
				image: { name: path.basename(texture, '.png'), data },

				// or there are lines where the opposite edge of the image is.
				is_clamped: true
			});

			this._add_placed(name, this._get_group('Terrain'), mesh, { translation: corner });
		}
	}

	/**
	 * Add a mesh for a liquid.
	 * @private
	 * @param {string} name
	 * @param {number} type - ID in the LiquidType table
	 * @param {{ positions: number[], indices: number[] }} surface
	 * @returns {Promise<number>}
	 */
	async _add_liquid_mesh(name, type, { positions, indices }) {
		if (!this.liquids.has(type))
			this.liquids.set(type, LIQUID_MATERIALS[await get_liquid_category(type)] ?? LIQUID_MATERIALS.water);

		const { color, roughness, glow, ...liquid } = this.liquids.get(type);
		const normals = positions.map((_, i) => i % 3 === 1 ? 1 : 0);
		return this._add_mesh(name + '_' + liquid.name, get_part({ vertices: positions, normals }, indices), {
			material: {
				name: liquid.name,
				pbrMetallicRoughness: { baseColorFactor: color, metallicFactor: 0, roughnessFactor: roughness },
				emissiveFactor: glow,
				alphaMode: color[3] < 1 ? 'BLEND' : undefined,
				doubleSided: true
			}
		});
	}

	/**
	 * @private
	 * @param {MapTile} tile
	 */
	async _add_liquids({ id, chunks, liquids }) {
		for (const { type, positions, indices } of get_tile_liquids(chunks, liquids)) {
			const corner = positions.slice(0, 3);
			const mesh = await this._add_liquid_mesh('liquid_' + id, type, { indices, positions: positions.map((value, i) => value - corner[i % 3]) });
			this._add_placed('liquid_' + id, this._get_group('Liquids'), mesh, { translation: this._from_origin(corner) });
		}
	}

	/**
	 * Get something that several objects can have, which is only loaded for the first of them.
	 * @private
	 * @param {number} file_data_id
	 * @param {string} extension - Of its file, if this is not known
	 * @param {function(string): Promise<object>} load
	 * @returns {Promise<object|null>} null if it could not be loaded
	 */
	async _get_shared(file_data_id, extension, load) {
		if (!this.models.has(file_data_id)) {
			const file = listfile.getByIDOrUnknown(file_data_id, extension);

			try {
				const staged = ExportHelper.replaceExtension(ExportHelper.getExportPath(file), '.glb');
				this.models.set(file_data_id, await load(staged, file));
			} catch (e) {
				log.write(e.stack);
				recorder.warn('Failed to export %s [%d]: %s', file, file_data_id, e.message);
				this.models.set(file_data_id, null);
			}
		}

		return this.models.get(file_data_id);
	}

	/**
	 * Add what has been exported as a file of its own.
	 * @private
	 * @param {string} staged
	 * @returns {number|undefined} undefined if it has no surfaces
	 */
	_add_staged(staged) {
		const file = path.normalize(staged);
		const glb = this.files.get(file);
		this.files.delete(file);

		// there is none if this was cancelled.
		const model = glb ? read_model(glb, path.basename(file, '.glb'), this.get_image) : null;
		return model === null ? undefined : this.writer.add_mesh(model);
	}

	/**
	 * @private
	 * @param {string|number} parent - Name of a group, or another object that it is a part of
	 * @param {number} file_data_id
	 * @param {{ translation: number[], rotation: number[], scale: number }} placement
	 * @param {object} [extras]
	 */
	async _add_model(parent, file_data_id, placement, extras) {
		const model = await this._get_shared(file_data_id, '.m2', async (staged, file) => {
			const data = await core.view.casc.getFile(file_data_id);
			const magic = data.readUInt32LE();
			data.seek(0);

			const Exporter = magic === constants.MAGIC.M3DT ? M3Exporter : M2Exporter;
			await new Exporter(data, undefined, file_data_id).exportAsGLTF(staged, this.helper, 'glb');
			return { file, mesh: this._add_staged(staged) };
		});

		if (model?.mesh === undefined)
			return;

		const { file, mesh } = model;
		const name = path.basename(file, path.extname(file));
		const source = { wow_file: file, wow_file_data_id: file_data_id, ...extras };

		if (typeof parent === 'number')
			this._add_placed(name, parent, mesh, placement, source);
		else
			this._add_placed(name, this._get_group(parent), mesh, { ...placement, translation: this._from_origin(placement.translation) }, source);
	}

	/**
	 * @private
	 * @param {object} placement - See MapTile.buildings
	 */
	async _add_building({ fileDataID, doodadSets, uniqueId, position, rotation, scale }) {
		const building = await this._get_shared(fileDataID, '.wmo', async (staged, file) => {
			const exporter = new WMOExporter(await core.view.casc.getFile(fileDataID), fileDataID);
			await exporter.exportAsGLTF(staged, this.helper, 'glb');

			const { wmo } = exporter;
			const liquids = [];
			for (const [i, group] of core.config.mapsIncludeLiquid ? wmo.groups.entries() : []) {
				const surface = group?.liquid ? get_building_liquid(group.liquid) : undefined;
				if (surface?.indices.length > 0)
					liquids.push(await this._add_liquid_mesh(path.basename(staged, '.glb') + '_' + i, get_wmo_liquid_type(wmo.flags, group), surface));
			}

			// the rest of it can take a lot of memory.
			const { doodadSets, doodads, fileDataIDs, doodadNames } = wmo;
			return { file, mesh: this._add_staged(staged), liquids, wmo: { doodadSets, doodads, fileDataIDs, doodadNames } };
		});

		if (building === null)
			return;

		const { file, mesh, liquids, wmo } = building;
		const name = path.basename(file, path.extname(file));
		const { translation, ...others } = get_placement(position, rotation, scale || 1024);
		const node = this._add_placed(name, this._get_group('Buildings'), mesh, { ...others, translation: this._from_origin(translation) }, {
			wow_file: file,
			wow_file_data_id: fileDataID,
			wow_placement_id: uniqueId
		});

		for (const liquid of liquids)
			this.writer.add_node({ name: name + '_liquid', parent: node, mesh: liquid });

		if (!core.config.mapsIncludeWMOSets)
			return;

		// the first set is always visible.
		const mask = Object.fromEntries([0, ...doodadSets].map(index => [index, { checked: true }]));
		for (const { doodads } of get_chosen_doodads(wmo, mask)) {
			for (const doodad of doodads) {
				if (this.helper.isCancelled())
					return;

				const file_data_id = wmo.fileDataIDs ? wmo.fileDataIDs[doodad.offset] : listfile.getByFilename(wmo.doodadNames[doodad.offset]);
				if (file_data_id > 0)
					await this._add_model(node, file_data_id, get_doodad_placement(doodad));
			}
		}
	}
}

/**
 * Exports map tiles to .glb files, which have the terrain and everything on it. Models are first exported
 * like any others, but without writing them to disk. Used like BlendExporter, with SETTINGS.
 */
class MapSceneExporter {
	constructor() {
		this.textures = new Map();
		this.images = new Map();
		this.size = 0;
	}

	/**
	 * Export a .glb file.
	 * @param {string} out - Path of the .glb file.
	 * @param {ExportHelper} helper
	 * @param {function(string): Promise} write - Exports tiles with ADTExporter to the given directory, and returns the
	 * result of it. To have several of them in one file, it returns a list.
	 */
	async export(out, helper, write) {
		if (!core.config.overwriteFiles && await generics.fileExists(out)) {
			log.write('Skipping export of %s (file exists, overwrite disabled)', out);
			return;
		}

		const directory = constants.BLENDER.STAGING_DIR;
		const files = new Map();
		let scene;

		ExportHelper.stagingDirectory = directory;
		staging.set_area({
			directory,
			files: new Set(),
			receive: async (file, data) => files.set(file, data),
			keep_texture: (key, convert) => this._keep_texture(key, convert)
		});

		try {
			const tiles = [await write(path.join(directory, 'maps'))].flat();
			if (helper.isCancelled())
				return;

			const get_image = data => this.images.get(get_image_key(data)) ?? Buffer.from(data);
			scene = new MapScene(path.basename(out, '.glb'), tiles[0].tile.origin, helper, { files, get_image });
			for (const { tile } of tiles)
				await scene.add_tile(tile);
		} finally {
			ExportHelper.stagingDirectory = null;
			staging.set_area(null);

			if (this.size > TEXTURE_LIMIT) {
				this.textures.clear();
				this.images.clear();
				this.size = 0;
			}
		}

		if (helper.isCancelled())
			return;

		helper.clearCurrentTask();
		helper.setCurrentTaskName(path.basename(out) + ', saving');
		await scene.writer.write(out);
		helper.clearCurrentTask();
	}

	/**
	 * Get a texture, which is only converted once. Many models of a map have the same.
	 * @private
	 * @param {string} key
	 * @param {function(): Promise<BufferWrapper>} convert
	 * @returns {Promise<BufferWrapper>}
	 */
	async _keep_texture(key, convert) {
		if (!this.textures.has(key)) {
			const texture = await convert();
			this.textures.set(key, texture);
			this.images.set(get_image_key(texture.raw), texture.raw);
			this.size += texture.byteLength;
		}

		return this.textures.get(key);
	}
}

/** Settings to export with, along with those of the user. */
MapSceneExporter.SETTINGS = SETTINGS;

/**
 * Get the textures of the terrain to use for a value of the setting exportMapQuality. Only Blender
 * can blend alpha maps, so they are replaced by baked textures.
 * @param {number} quality
 * @returns {number}
 */
MapSceneExporter.get_quality = quality => quality === -1 ? 4096 : quality;

module.exports = MapSceneExporter;
