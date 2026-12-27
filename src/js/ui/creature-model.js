/*!
	Part of wow.export (https://github.com/Kruithne/wow.export), License: MIT
	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */

// Models of creatures as they are exported, which does not depend on the Creatures tab. Many
// of them are NPCs, which are made from the model of a race with customizations and equipment.
const core = require('../core');
const log = require('../log');
const recorder = require('../export-recorder');
const ExportHelper = require('../casc/export-helper');
const BLPFile = require('../casc/blp');
const M2RendererGL = require('../3D/renderers/M2RendererGL');
const CharMaterialRenderer = require('../3D/renderers/CharMaterialRenderer');
const M2Exporter = require('../3D/exporters/M2Exporter');
const CharacterExporter = require('../3D/exporters/CharacterExporter');

const DBModelFileData = require('../db/caches/DBModelFileData');
const DBCreatures = require('../db/caches/DBCreatures');
const DBCreatureList = require('../db/caches/DBCreatureList');
const DBMountsAndPets = require('../db/caches/DBMountsAndPets');
const DBCharacterCustomization = require('../db/caches/DBCharacterCustomization');
const DBCreatureDisplayExtra = require('../db/caches/DBCreatureDisplayExtra');
const DBNpcEquipment = require('../db/caches/DBNpcEquipment');
const DBItemModels = require('../db/caches/DBItemModels');
const DBComponentModelFileData = require('../db/caches/DBComponentModelFileData');
const DBItemDisplayInfoModelMatRes = require('../db/caches/DBItemDisplayInfoModelMatRes');
const DBItemGeosets = require('../db/caches/DBItemGeosets');
const DBItemCharTextures = require('../db/caches/DBItemCharTextures');
const DBItems = require('../db/caches/DBItems');
const { get_attachment_ids_for_slot, get_slot_layer, ATTACHMENT_ID, SHOULDER_SLOT_L } = require('../wow/EquipmentSlots');
const character_appearance = require('./character-appearance');
const model_utils = require('./model-viewer-utils');

// CG constants from DBItemGeosets
const CG = DBItemGeosets.CG;

// slot id to geoset group mapping for collection models
const SLOT_TO_GEOSET_GROUPS = {
	1: [{ group_index: 0, char_geoset: CG.HELM }, { group_index: 1, char_geoset: CG.SKULL }],
	5: [{ group_index: 0, char_geoset: CG.SLEEVES }, { group_index: 1, char_geoset: CG.CHEST }, { group_index: 2, char_geoset: CG.TROUSERS }, { group_index: 3, char_geoset: CG.TORSO }, { group_index: 4, char_geoset: CG.ARM_UPPER }],
	6: [{ group_index: 0, char_geoset: CG.BELT }],
	7: [{ group_index: 0, char_geoset: CG.PANTS }, { group_index: 1, char_geoset: CG.KNEEPADS }, { group_index: 2, char_geoset: CG.TROUSERS }],
	8: [{ group_index: 0, char_geoset: CG.BOOTS }, { group_index: 1, char_geoset: CG.FEET }],
	10: [{ group_index: 0, char_geoset: CG.GLOVES }, { group_index: 1, char_geoset: CG.HAND_ATTACHMENT }],
	15: [{ group_index: 0, char_geoset: CG.CLOAK }]
};

// number of times that load_data() reports what it is loading.
const LOAD_STEPS = 7;

/**
 * Load the data tables which are needed for creatures.
 * @param {function(string): Promise} on_progress - Called with what is being loaded
 */
const load_data = async (on_progress) => {
	await on_progress('Loading model file data...');
	await DBModelFileData.initializeModelFileData();

	await on_progress('Loading creature data...');
	await DBCreatures.initializeCreatureData();

	await on_progress('Loading character customization data...');
	await DBCharacterCustomization.ensureInitialized();

	await on_progress('Loading creature display extras...');
	await DBCreatureDisplayExtra.ensureInitialized();

	await on_progress('Loading NPC equipment data...');
	await DBNpcEquipment.ensureInitialized();

	await on_progress('Loading item data...');
	await DBItemModels.ensureInitialized();
	await DBItemGeosets.ensureInitialized();
	await DBItemCharTextures.ensureInitialized();
	await DBItems.ensureInitialized();

	await on_progress('Loading creature list...');
	await DBCreatureList.initialize_creature_list();
};

/**
 * Build equipment data for a character-model creature.
 * Returns Map<slot_id, { display_id, item_id? }> or null.
 */
const build_creature_equipment = (extra_display_id, creature) => {
	const equipment = new Map();

	// armor from NpcModelItemSlotDisplayInfo (display-ID-based)
	const npc_armor = DBNpcEquipment.get_equipment(extra_display_id);
	if (npc_armor) {
		for (const [slot_id, display_id] of npc_armor)
			equipment.set(slot_id, { display_id });
	}

	// weapons from Creature.AlwaysItem (item-ID-based)
	if (creature.always_items) {
		for (let i = 0; i < creature.always_items.length && i < 2; i++) {
			const item_id = creature.always_items[i];
			const slot_id = i === 0 ? 16 : 17;
			const display_id = DBItemModels.getDisplayId(item_id);
			if (display_id !== undefined)
				equipment.set(slot_id, { display_id, item_id });
		}
	}

	return equipment.size > 0 ? equipment : null;
};

/**
 * Get the texture of the equipped cloak, which is a geoset of the character model.
 * @param {Map<number, { display_id: number }>|null} equipment
 * @returns {number|undefined}
 */
const get_cloak_texture = (equipment) => {
	return DBItemDisplayInfoModelMatRes.getCloakTexture(equipment?.get(15)?.display_id);
};

/**
 * Apply equipment geosets to the geosets of a character model.
 * @param {Array<{ id: number, checked: boolean }>} geosets
 * @param {Map<number, { display_id: number }>} equipment
 * @param {object} extra - extended display info of the creature
 */
const apply_equipment_geosets = (geosets, equipment, extra) => {
	// build display-id-based slot map for armor
	const slot_display_map = new Map();
	for (const [slot_id, entry] of equipment) {
		if (slot_id <= 19)
			slot_display_map.set(slot_id, entry.display_id);
	}

	if (slot_display_map.size === 0)
		return;

	const equipment_geosets = DBItemGeosets.calculateEquipmentGeosetsByDisplay(slot_display_map);
	const affected_groups = DBItemGeosets.getAffectedCharGeosetsByDisplay(slot_display_map);

	for (const char_geoset of affected_groups) {
		const base = char_geoset * 100;
		const range_start = base + 1;
		const range_end = base + 99;

		for (const geoset of geosets) {
			if (geoset.id >= range_start && geoset.id <= range_end)
				geoset.checked = false;
		}

		const value = equipment_geosets.get(char_geoset);
		if (value !== undefined) {
			const target_geoset_id = base + value;
			for (const geoset of geosets) {
				if (geoset.id === target_geoset_id)
					geoset.checked = true;
			}
		}
	}

	// helmet hide geosets
	const head_entry = equipment.get(1);
	if (head_entry && extra) {
		const hide_groups = DBItemGeosets.getHelmetHideGeosetsByDisplayId(
			head_entry.display_id,
			extra.DisplayRaceID,
			extra.DisplaySexID
		);

		for (const char_geoset of hide_groups) {
			const base = char_geoset * 100;
			const range_start = base + 1;
			const range_end = base + 99;

			for (const geoset of geosets) {
				if (geoset.id >= range_start && geoset.id <= range_end)
					geoset.checked = false;
			}
		}
	}
};

/**
 * Draw the textures of equipment onto the skin of a character model.
 * @param {Map<number, { display_id: number, item_id?: number }>} equipment
 * @param {object} extra - extended display info of the creature
 * @param {number} layout_id
 * @param {Map<number, CharMaterialRenderer>} chr_materials - materials by texture type (mutated)
 */
const apply_equipment_textures = async (equipment, extra, layout_id, chr_materials) => {
	const sections = DBCharacterCustomization.get_texture_sections(layout_id);
	if (!sections)
		return;

	const section_by_type = new Map();
	for (const section of sections)
		section_by_type.set(section.SectionType, section);

	const texture_layer_map = DBCharacterCustomization.get_model_texture_layer_map();
	let base_layer = null;
	for (const [key, layer] of texture_layer_map) {
		if (!key.startsWith(layout_id + '-'))
			continue;

		if (layer.TextureSectionTypeBitMask === -1 && layer.TextureType === 1) {
			base_layer = layer;
			break;
		}
	}

	const layers_by_section = new Map();
	for (const [key, layer] of texture_layer_map) {
		if (!key.startsWith(layout_id + '-'))
			continue;

		if (layer.TextureSectionTypeBitMask === -1)
			continue;

		for (let section_type = 0; section_type < 9; section_type++) {
			if ((1 << section_type) & layer.TextureSectionTypeBitMask) {
				if (!layers_by_section.has(section_type))
					layers_by_section.set(section_type, layer);
			}
		}
	}

	if (base_layer) {
		for (let section_type = 0; section_type < 9; section_type++) {
			if (!layers_by_section.has(section_type))
				layers_by_section.set(section_type, base_layer);
		}
	}

	for (const [slot_id, entry] of equipment) {
		// use display-ID-based lookup for armor, item-ID-based for weapons
		const item_textures = entry.item_id
			? DBItemCharTextures.getItemTextures(entry.item_id, extra?.DisplayRaceID, extra?.DisplaySexID, undefined, extra?.DisplayClassID)
			: DBItemCharTextures.getTexturesByDisplayId(entry.display_id, extra?.DisplayRaceID, extra?.DisplaySexID, extra?.DisplayClassID);

		if (!item_textures)
			continue;

		for (const texture of item_textures) {
			const section = section_by_type.get(texture.section);
			if (!section)
				continue;

			const layer = layers_by_section.get(texture.section);
			if (!layer)
				continue;

			// item textures overlay the skin; none/blit straight-copy would
			// erase the body where the texture is transparent (e.g. sleeves),
			// so force alpha compositing for those layers
			const item_layer = (layer.BlendMode === 0 || layer.BlendMode === 1) ? { ...layer, BlendMode: 15 } : layer;

			const chr_model_material = DBCharacterCustomization.get_model_material(layout_id, layer.TextureType);
			if (!chr_model_material)
				continue;

			let chr_material;
			if (!chr_materials.has(chr_model_material.TextureType)) {
				chr_material = new CharMaterialRenderer(chr_model_material.TextureType, chr_model_material.Width, chr_model_material.Height);
				chr_materials.set(chr_model_material.TextureType, chr_material);
				await chr_material.init();
			} else {
				chr_material = chr_materials.get(chr_model_material.TextureType);
			}

			const slot_layer = get_slot_layer(slot_id);
			const item_material = {
				ChrModelTextureTargetID: (slot_layer * 100) + texture.section,
				FileDataID: texture.fileDataID
			};

			await chr_material.setTextureTarget(item_material, section, chr_model_material, item_layer, true);
		}
	}
};

/**
 * Load the 3D models of an equipped item.
 * Attachment models follow a single bone, collection models share the character skeleton.
 * @param {GLContext} [gl_context]
 * @param {number} slot_id
 * @param {{ display_id: number, item_id?: number }} entry
 * @param {object} extra - extended display info of the creature
 * @param {Array} bones - bones of the character model
 * @returns {Promise<{ attachments: Array<{ renderer: M2RendererGL, attachment_id: number }>, collections: M2RendererGL[] }>}
 */
const load_equipment_models = async (gl_context, slot_id, entry, extra, bones) => {
	const attachments = [];
	const collections = [];

	// use item-ID-based lookup for weapons, display-ID-based for armor
	const display = entry.item_id
		? DBItemModels.getItemDisplay(entry.item_id, extra?.DisplayRaceID, extra?.DisplaySexID)
		: DBItemModels.getDisplayData(entry.display_id, extra?.DisplayRaceID, extra?.DisplaySexID);

	if (!gl_context || !display?.models)
		return { attachments, collections };

	let attachment_ids = get_attachment_ids_for_slot(slot_id) || [];
	if (slot_id === SHOULDER_SLOT_L) {
		// NPCs have a single shoulder slot, which holds the models of both sides
		attachment_ids = display.models.map(file_data_id => {
			const is_right = DBComponentModelFileData.getInfo(file_data_id)?.positionIndex === 1;
			return is_right ? ATTACHMENT_ID.SHOULDER_RIGHT : ATTACHMENT_ID.SHOULDER_LEFT;
		});
	} else if (slot_id === 16 && entry.item_id && DBItems.isItemBow(entry.item_id)) {
		// bows held in left hand
		attachment_ids = [ATTACHMENT_ID.HAND_LEFT];
	}

	for (let i = 0; i < display.models.length; i++) {
		const file_data_id = display.models[i];
		const is_attachment = i < attachment_ids.length;

		try {
			const file = await core.view.casc.getFile(file_data_id);
			const renderer = new M2RendererGL(file, gl_context, false, false);
			await renderer.load();

			if (!is_attachment) {
				if (bones)
					renderer.buildBoneRemapTable(bones);

				const slot_geosets = SLOT_TO_GEOSET_GROUPS[slot_id];
				if (slot_geosets && display.attachmentGeosetGroup) {
					renderer.hideAllGeosets();
					for (const mapping of slot_geosets) {
						const value = display.attachmentGeosetGroup[mapping.group_index];
						if (value !== undefined)
							renderer.setGeosetGroupDisplay(mapping.char_geoset, 1 + value);
					}
				}
			}

			await renderer.applyReplaceableTextures({ textures: display.modelTextures[i] });

			if (is_attachment)
				attachments.push({ renderer, attachment_id: attachment_ids[i] });
			else
				collections.push(renderer);

			log.write('Loaded creature %s model %d for slot %d', is_attachment ? 'attachment' : 'collection', file_data_id, slot_id);
		} catch (e) {
			recorder.warn('Failed to load creature equipment model %d: %s', file_data_id, e.message);
		}
	}

	return { attachments, collections };
};

/**
 * Load a character-model creature that is not being previewed, so that it can be
 * exported with the same geosets and equipment models that a preview would have.
 * @param {GLContext} gl_context
 * @param {number} file_data_id
 * @param {object} extra - extended display info of the creature
 * @param {Array} customization_choices
 * @param {Map<number, { display_id: number, item_id?: number }>|null} equipment
 */
const load_export_character = async (gl_context, file_data_id, extra, customization_choices, equipment) => {
	const character = { renderer: null, geosets: [], equipment_renderers: new Map(), collection_renderers: new Map() };

	character.renderer = new M2RendererGL(await core.view.casc.getFile(file_data_id), gl_context, false, false);
	await character.renderer.load();

	const skin = await character.renderer.m2.getSkin(0);
	character.geosets = skin.subMeshes.map(mesh => ({ id: mesh.submeshID, checked: true }));
	character_appearance.apply_customization_geosets(character.geosets, customization_choices);

	if (equipment) {
		apply_equipment_geosets(character.geosets, equipment, extra);

		for (const [slot_id, entry] of equipment) {
			const { attachments, collections } = await load_equipment_models(gl_context, slot_id, entry, extra, character.renderer.bones);
			character.equipment_renderers.set(slot_id, { renderers: attachments, display_id: entry.display_id });
			character.collection_renderers.set(slot_id, { renderers: collections, display_id: entry.display_id });
		}
	}

	return character;
};

const dispose_export_character = (character) => {
	character.renderer?.dispose();

	for (const entry of character.equipment_renderers.values()) {
		for (const { renderer } of entry.renderers)
			renderer.dispose();
	}

	for (const entry of character.collection_renderers.values()) {
		for (const renderer of entry.renderers)
			renderer.dispose();
	}
};

/**
 * Add the 3D models of the equipment to an export.
 * @param {M2Exporter} exporter
 * @param {string} format
 * @param {{ renderer: M2RendererGL, equipment_renderers: Map, collection_renderers: Map }} character
 * @param {Map<number, { display_id: number, item_id?: number }>|null} equipment
 * @param {boolean} apply_pose - whether the character is exported in its current pose
 */
const add_equipment_to_export = (exporter, format, character, equipment, apply_pose) => {
	const char_exporter = new CharacterExporter(character.renderer, character.equipment_renderers, character.collection_renderers);
	const is_rigged = format !== 'OBJ' && format !== 'STL';

	const models = char_exporter.get_equipment_geometry(apply_pose).map(geom => ({
		...geom,
		item_id: equipment?.get(geom.slot_id)?.item_id,
		display_id: equipment?.get(geom.slot_id)?.display_id,
		textures: geom.renderer.replaceable_textures ?? []
	}));

	if (is_rigged) {
		exporter.setEquipmentModelsGLTF(models);
		return;
	}

	// without a skeleton or pose, attached models still have to be moved to where they are worn
	if (!apply_pose) {
		for (const { vertices, attachment } of models) {
			if (!attachment)
				continue;

			const [x, y, z] = attachment.position;
			for (let i = 0; i < vertices.length; i += 3) {
				vertices[i] += x;
				vertices[i + 1] += z;
				vertices[i + 2] -= y;
			}
		}
	}

	exporter.setEquipmentModels(models);
};

/**
 * Get the size to export a creature with, which models do not have themselves.
 * @param {number} display_id
 * @returns {number}
 */
const get_export_scale = (display_id) => {
	return core.config.modelsExportCreatureScale ? DBCreatures.getDisplayInfo(display_id)?.scale ?? 1 : 1;
};

/**
 * Get the model of an NPC, which is that of its race.
 * @param {object} extra - extended display info of the creature
 * @returns {{ chr_model_id: number|undefined, file_data_id: number|undefined }}
 */
const get_npc_model = (extra) => {
	const chr_model_id = DBCharacterCustomization.get_chr_model_id(extra.DisplayRaceID, extra.DisplaySexID);
	const file_data_id = chr_model_id !== undefined ? DBCharacterCustomization.get_model_file_data_id(chr_model_id) : undefined;
	return { chr_model_id, file_data_id };
};

/**
 * Load the skin that some NPCs have in place of the one made from their customizations.
 * @param {object} extra - extended display info of the creature
 * @returns {Promise<BLPFile|null>}
 */
const load_baked_texture = async (extra) => {
	const bake_id = extra.HDBakeMaterialResourcesID || extra.BakeMaterialResourcesID;
	const file_data_id = bake_id > 0 ? DBCharacterCustomization.get_texture_file_data_id(bake_id) : undefined;
	if (!file_data_id)
		return null;

	try {
		return new BLPFile(await core.view.casc.getFile(file_data_id));
	} catch (e) {
		recorder.warn('Failed to load baked NPC texture %d: %s', file_data_id, e.message);
		return null;
	}
};

/**
 * Get what an NPC is made of.
 * @param {{ displayID: number, always_items?: number[] }} creature
 * @param {number} chr_model_id - model of its race
 */
const get_npc_look = (creature, chr_model_id) => {
	const extra_id = DBCreatures.getDisplayInfo(creature.displayID).extendedDisplayInfoID;

	return {
		extra: DBCreatureDisplayExtra.get_extra(extra_id),
		equipment: build_creature_equipment(extra_id, creature),
		customization_choices: DBCreatureDisplayExtra.get_customization_choices(extra_id),
		layout_id: DBCharacterCustomization.get_texture_layout_id(chr_model_id)
	};
};

/**
 * Put together the textures of an NPC, such as its skin along with the armor that is drawn on it.
 * @param {object} look - from get_npc_look()
 * @param {function(Map<number, CharMaterialRenderer>): Promise} callback - Called with materials by
 * texture type, which are disposed of afterwards
 */
const with_npc_materials = async ({ extra, equipment, customization_choices, layout_id }, callback) => {
	const materials = new Map();

	try {
		await character_appearance.apply_customization_textures(null, customization_choices, layout_id, materials, await load_baked_texture(extra));

		if (equipment)
			await apply_equipment_textures(equipment, extra, layout_id, materials);

		await callback(materials);
	} finally {
		character_appearance.dispose_materials(materials);
	}
};

/**
 * Load an NPC so that it can be drawn, but without showing it in a tab.
 * @param {object} options
 * @param {GLContext} options.gl_context
 * @param {number} options.file_data_id - model of its race
 * @param {number} options.chr_model_id
 * @param {{ displayID: number, always_items?: number[] }} options.creature
 * @returns {Promise<{ renderer: M2RendererGL, equipment_renderers: Map, collection_renderers: Map, dispose: function }>}
 */
const load_npc = async ({ gl_context, file_data_id, chr_model_id, creature }) => {
	const look = get_npc_look(creature, chr_model_id);
	const character = await load_export_character(gl_context, file_data_id, look.extra, look.customization_choices, look.equipment);
	const dispose = () => dispose_export_character(character);
	const { renderer } = character;

	try {
		for (const [index, { checked }] of character.geosets.entries())
			renderer.draw_calls[index].visible = checked;

		const cloak_texture = get_cloak_texture(look.equipment);
		if (cloak_texture)
			await renderer.overrideTextureType(DBItemDisplayInfoModelMatRes.CLOAK_TEXTURE_TYPE, cloak_texture);

		await with_npc_materials(look, materials => character_appearance.upload_textures_to_gpu(renderer, materials));
	} catch (e) {
		dispose();
		throw e;
	}

	return { ...character, dispose };
};

/**
 * Create an exporter for an NPC which is not being previewed.
 * @param {object} options
 * @param {GLContext} options.gl_context
 * @param {BufferWrapper} options.data - model of its race
 * @param {number} options.file_data_id
 * @param {number} options.chr_model_id
 * @param {{ displayID: number, always_items?: number[] }} options.creature
 * @param {string} options.format
 * @returns {Promise<{ exporter: M2Exporter, dispose: function }>} dispose has to be called after exporting
 */
const create_npc_exporter = async ({ gl_context, data, file_data_id, chr_model_id, creature, format }) => {
	const look = get_npc_look(creature, chr_model_id);
	const { equipment } = look;

	const exporter = new M2Exporter(data, [get_cloak_texture(equipment)], file_data_id);
	exporter.setScale(get_export_scale(creature.displayID));

	await with_npc_materials(look, async materials => {
		for (const [texture_type, chr_material] of materials) {
			await chr_material.update();
			exporter.addURITexture(texture_type, chr_material.getURI());
		}
	});

	const character = await load_export_character(gl_context, file_data_id, look.extra, look.customization_choices, equipment);
	const dispose = () => dispose_export_character(character);

	try {
		exporter.setGeosetMask(character.geosets);
		add_equipment_to_export(exporter, format, character, equipment, false);
	} catch (e) {
		dispose();
		throw e;
	}

	return { exporter, dispose };
};

/**
 * Export an NPC.
 * @param {M2Exporter} exporter
 * @param {string} out - path with the extension of the format
 * @param {string} format
 * @param {ExportHelper} helper
 * @param {Array} file_manifest
 * @param {BlendExporter|null} blend
 * @returns {Promise<string[]>} models which were exported, there are several if geosets are split
 */
const export_npc = async (exporter, out, format, helper, file_manifest, blend) => {
	if (format === 'BLEND')
		await blend.export(out, '.scene', helper, staged_path => exporter.exportAsGLTF(staged_path, helper, 'scene'));
	else if (format === 'OBJ')
		return await exporter.exportAsOBJ(out, false, helper, file_manifest, core.config.modelsExportSplitGeosets) ?? [out];
	else if (format === 'STL')
		await exporter.exportAsSTL(out, false, helper, file_manifest);
	else
		await exporter.exportAsGLTF(out, helper, format.toLowerCase());

	return [out];
};

/**
 * Get the skins of the model of a creature which is not an NPC, and which of them is its own.
 * @param {object} creature
 * @param {number} file_data_id - Model of the creature
 * @returns {{ skins: object[], skin: object|undefined }}
 */
const get_creature_skins = (creature, file_data_id) => {
	const displays = DBCreatures.getCreatureDisplaysByFileDataID(file_data_id) ?? [];
	const skins = model_utils.get_skins(file_data_id, displays, creature.displayID);
	return { skins, skin: skins.find(skin => skin.display.ID === creature.displayID) ?? skins[0] };
};

/**
 * Get what a creature which is not an NPC looks like in the game. This is the same as in
 * the preview, unless something is changed there.
 * @param {object} creature
 * @param {BufferWrapper} data - Contents of the model, which has to be an M2
 * @param {number} file_data_id
 * @returns {Promise<{ textures: number[], geosets: Array<{ id: number, checked: boolean }> }>}
 */
const get_creature_appearance = async (creature, data, file_data_id) => {
	const { skin } = get_creature_skins(creature, file_data_id);
	const geosets = await new M2Exporter(data, [], file_data_id).getDefaultGeosets();
	data.seek(0);

	if (skin !== undefined)
		model_utils.apply_skin_geosets(geosets, skin.display);

	return { textures: skin?.display.textures ?? [], geosets };
};

/**
 * Get a function which names files after what is exported. They have the same name as in the
 * application, unless this would replace the files of something else with the same name.
 * @param {string} folder
 * @param {Iterable<{ id: number, name: string }>} entries - Everything that can be exported to this folder
 * @returns {function({ id: number, name: string }): string} without extension
 */
const create_file_namer = (folder, entries) => {
	const get_base = ({ name }) => ExportHelper.sanitizeFilename(name).trim();

	const counts = new Map();
	for (const entry of entries) {
		const key = get_base(entry).toLowerCase();
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}

	return entry => {
		const base = get_base(entry);
		const is_unique = base.length > 0 && counts.get(base.toLowerCase()) === 1;
		return folder + '/' + (is_unique ? base : base + '_' + entry.id);
	};
};

const mount_and_pet_namers = new Map();

/**
 * Get where to export a mount or pet to, which is different for each of its looks.
 * @param {MountOrPet} entry - From DBMountsAndPets
 * @returns {string} without extension
 */
const get_mount_or_pet_file = (entry) => {
	if (!mount_and_pet_namers.has(entry.kind)) {
		const entries = entry.kind === 'mount' ? DBMountsAndPets.get_all_mounts() : DBMountsAndPets.get_all_pets();
		mount_and_pet_namers.set(entry.kind, create_file_namer(entry.kind + 's', entries.values()));
	}

	const file = mount_and_pet_namers.get(entry.kind)(entry);
	return entry.displayID === entry.display_ids[0] ? file : file + '_' + entry.displayID;
};

module.exports = {
	LOAD_STEPS,
	load_data,
	create_file_namer,
	get_mount_or_pet_file,
	get_creature_skins,
	get_creature_appearance,
	build_creature_equipment,
	get_cloak_texture,
	apply_equipment_geosets,
	apply_equipment_textures,
	load_equipment_models,
	add_equipment_to_export,
	get_export_scale,
	get_npc_model,
	load_npc,
	create_npc_exporter,
	export_npc
};
