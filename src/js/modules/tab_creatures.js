/*!
	Part of wow.export (https://github.com/Kruithne/wow.export), License: MIT
	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */
const log = require('../log');
const util = require('util');
const ExportHelper = require('../casc/export-helper');
const BlendExporter = require('../3D/exporters/BlendExporter');
const listfile = require('../casc/listfile');
const EncryptionError = require('../casc/blte-reader').EncryptionError;
const InstallType = require('../install-type');
const listboxContext = require('../ui/listbox-context');
const CharMaterialRenderer = require('../3D/renderers/CharMaterialRenderer');

const BLPFile = require('../casc/blp');
const M2RendererGL = require('../3D/renderers/M2RendererGL');
const M2Exporter = require('../3D/exporters/M2Exporter');
const CharacterExporter = require('../3D/exporters/CharacterExporter');

const DBModelFileData = require('../db/caches/DBModelFileData');
const DBCreatures = require('../db/caches/DBCreatures');
const DBCreatureList = require('../db/caches/DBCreatureList');
const DBCharacterCustomization = require('../db/caches/DBCharacterCustomization');
const DBCreatureDisplayExtra = require('../db/caches/DBCreatureDisplayExtra');
const DBNpcEquipment = require('../db/caches/DBNpcEquipment');
const DBItemModels = require('../db/caches/DBItemModels');
const DBComponentModelFileData = require('../db/caches/DBComponentModelFileData');
const DBItemDisplayInfoModelMatRes = require('../db/caches/DBItemDisplayInfoModelMatRes');
const DBItemGeosets = require('../db/caches/DBItemGeosets');
const DBItemCharTextures = require('../db/caches/DBItemCharTextures');
const DBItems = require('../db/caches/DBItems');
const { get_slot_name, get_attachment_ids_for_slot, get_slot_layer, ATTACHMENT_ID, SHOULDER_SLOT_L } = require('../wow/EquipmentSlots');

const textureRibbon = require('../ui/texture-ribbon');
const textureExporter = require('../ui/texture-exporter');
const modelViewerUtils = require('../ui/model-viewer-utils');
const character_appearance = require('../ui/character-appearance');

const active_skins = new Map();
let selected_variant_texture_ids = new Array();

let active_renderer;
let active_file_data_id;
let active_creature;
let is_character_model = false;
const creature_chr_materials = new Map();

// equipment state
const equipment_model_renderers = new Map();
const collection_model_renderers = new Map();
let creature_equipment = null;
let creature_extra_info = null;
let creature_layout_id = 0;
let equipment_refresh_lock = false;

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

const get_creature_displays = (file_data_id) => {
	return DBCreatures.getCreatureDisplaysByFileDataID(file_data_id) ?? [];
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
 * Build checklist array for equipment toggle UI.
 */
const build_equipment_checklist = (equipment) => {
	if (!equipment)
		return [];

	const list = [];
	for (const [slot_id, entry] of equipment) {
		const slot_name = get_slot_name(slot_id) ?? 'Slot ' + slot_id;
		list.push({
			id: slot_id,
			label: slot_name + ' (' + entry.display_id + ')',
			checked: true
		});
	}

	list.sort((a, b) => a.id - b.id);
	return list;
};

/**
 * Get enabled equipment slots from the checklist.
 */
const get_enabled_equipment = () => {
	if (!creature_equipment)
		return null;

	const enabled = new Map();
	const checklist = creature_equipment._checklist;
	if (!checklist)
		return creature_equipment;

	for (const item of checklist) {
		if (item.checked && creature_equipment.has(item.id))
			enabled.set(item.id, creature_equipment.get(item.id));
	}

	return enabled.size > 0 ? enabled : null;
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
 * Apply equipment geosets to creature character model.
 */
const apply_creature_equipment_geosets = (core) => {
	if (!active_renderer || !is_character_model)
		return;

	const geosets = core.view.creatureViewerGeosets;
	if (!geosets || geosets.length === 0)
		return;

	const enabled = get_enabled_equipment();
	if (!enabled)
		return;

	apply_equipment_geosets(geosets, enabled, creature_extra_info);
	active_renderer.updateGeosets();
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
 * Apply equipment textures to creature character model.
 */
const apply_creature_equipment_textures = async (core) => {
	if (!active_renderer || !is_character_model)
		return;

	const enabled = get_enabled_equipment();
	if (!enabled)
		return;

	// cloaks have their own texture rather than being part of the skin
	const cloak_texture = get_cloak_texture(enabled);
	if (cloak_texture)
		await active_renderer.overrideTextureType(DBItemDisplayInfoModelMatRes.CLOAK_TEXTURE_TYPE, cloak_texture);

	if (creature_layout_id !== 0)
		await apply_equipment_textures(enabled, creature_extra_info, creature_layout_id, creature_chr_materials);
};

/**
 * Load the 3D models of an equipped item.
 * Attachment models follow a single bone, collection models share the character skeleton.
 * @param {object} core
 * @param {number} slot_id
 * @param {{ display_id: number, item_id?: number }} entry
 * @param {object} extra - extended display info of the creature
 * @param {Array} bones - bones of the character model
 * @returns {Promise<{ attachments: Array<{ renderer: M2RendererGL, attachment_id: number }>, collections: M2RendererGL[] }>}
 */
const load_equipment_models = async (core, slot_id, entry, extra, bones) => {
	const attachments = [];
	const collections = [];

	// use item-ID-based lookup for weapons, display-ID-based for armor
	const display = entry.item_id
		? DBItemModels.getItemDisplay(entry.item_id, extra?.DisplayRaceID, extra?.DisplaySexID)
		: DBItemModels.getDisplayData(entry.display_id, extra?.DisplayRaceID, extra?.DisplaySexID);

	const gl_context = core.view.creatureViewerContext?.gl_context;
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
			log.write('Failed to load creature equipment model %d: %s', file_data_id, e.message);
		}
	}

	return { attachments, collections };
};

/**
 * Apply equipment 3D models (weapons, shoulders, helmets, capes, etc.).
 */
const apply_creature_equipment_models = async (core) => {
	if (!active_renderer || !is_character_model)
		return;

	const enabled = get_enabled_equipment();

	// dispose models for slots no longer enabled
	for (const slot_id of equipment_model_renderers.keys()) {
		if (!enabled?.has(slot_id)) {
			const entry = equipment_model_renderers.get(slot_id);
			for (const { renderer } of entry.renderers)
				renderer.dispose();

			equipment_model_renderers.delete(slot_id);
		}
	}

	for (const slot_id of collection_model_renderers.keys()) {
		if (!enabled?.has(slot_id)) {
			const entry = collection_model_renderers.get(slot_id);
			for (const renderer of entry.renderers)
				renderer.dispose();

			collection_model_renderers.delete(slot_id);
		}
	}

	if (!enabled)
		return;

	for (const [slot_id, entry] of enabled) {
		const existing_equip = equipment_model_renderers.get(slot_id);
		const existing_coll = collection_model_renderers.get(slot_id);
		if ((existing_equip?.display_id === entry.display_id) && (existing_coll?.display_id === entry.display_id || !existing_coll))
			continue;

		// dispose old if display changed
		if (existing_equip) {
			for (const { renderer } of existing_equip.renderers)
				renderer.dispose();

			equipment_model_renderers.delete(slot_id);
		}

		if (existing_coll) {
			for (const renderer of existing_coll.renderers)
				renderer.dispose();

			collection_model_renderers.delete(slot_id);
		}

		const { attachments, collections } = await load_equipment_models(core, slot_id, entry, creature_extra_info, active_renderer.bones);

		if (attachments.length > 0)
			equipment_model_renderers.set(slot_id, { renderers: attachments, display_id: entry.display_id });

		if (collections.length > 0)
			collection_model_renderers.set(slot_id, { renderers: collections, display_id: entry.display_id });
	}
};

/**
 * Dispose all creature equipment model renderers.
 */
const dispose_creature_equipment = () => {
	for (const entry of equipment_model_renderers.values()) {
		for (const { renderer } of entry.renderers)
			renderer.dispose();
	}
	equipment_model_renderers.clear();

	for (const entry of collection_model_renderers.values()) {
		for (const renderer of entry.renderers)
			renderer.dispose();
	}
	collection_model_renderers.clear();

	creature_equipment = null;
	creature_extra_info = null;
	creature_layout_id = 0;
};

/**
 * Full equipment refresh: geosets, textures, models.
 */
const refresh_creature_equipment = async (core) => {
	if (!active_renderer || !is_character_model || !creature_equipment)
		return;

	// re-apply customization geosets first (reset)
	const display_info = DBCreatures.getDisplayInfo(active_creature.displayID);
	const customization_choices = DBCreatureDisplayExtra.get_customization_choices(display_info.extendedDisplayInfoID);
	character_appearance.apply_customization_geosets(core.view.creatureViewerGeosets, customization_choices);

	// re-apply customization textures (reset materials)
	let baked_npc_blp = null;
	const bake_id = creature_extra_info.HDBakeMaterialResourcesID || creature_extra_info.BakeMaterialResourcesID;
	if (bake_id > 0) {
		const bake_fdid = DBCharacterCustomization.get_texture_file_data_id(bake_id);
		if (bake_fdid) {
			try {
				const bake_data = await core.view.casc.getFile(bake_fdid);
				baked_npc_blp = new BLPFile(bake_data);
			} catch (e) {
				log.write('Failed to load baked NPC texture %d: %s', bake_fdid, e.message);
			}
		}
	}

	await character_appearance.apply_customization_textures(
		active_renderer,
		customization_choices,
		creature_layout_id,
		creature_chr_materials,
		baked_npc_blp
	);

	// apply equipment on top
	apply_creature_equipment_geosets(core);
	await apply_creature_equipment_textures(core);
	await character_appearance.upload_textures_to_gpu(active_renderer, creature_chr_materials);
	await apply_creature_equipment_models(core);
};

const preview_creature = async (core, creature) => {
	using _lock = core.create_busy_lock();
	core.setToast('progress', util.format('Loading %s, please wait...', creature.name), null, -1, false);
	log.write('Previewing creature %s (ID: %d)', creature.name, creature.id);

	const state = modelViewerUtils.create_view_state(core, 'creature');
	textureRibbon.reset();
	modelViewerUtils.clear_texture_preview(state);

	core.view.creatureViewerSkins = [];
	core.view.creatureViewerSkinsSelection = [];
	core.view.creatureViewerAnims = [];
	core.view.creatureViewerAnimSelection = null;

	try {
		if (active_renderer) {
			active_renderer.dispose();
			active_renderer = null;
			active_file_data_id = null;
			active_creature = null;
		}

		character_appearance.dispose_materials(creature_chr_materials);
		dispose_creature_equipment();
		active_skins.clear();
		selected_variant_texture_ids.length = 0;
		is_character_model = false;
		core.view.creatureViewerEquipment = [];

		const display_info = DBCreatures.getDisplayInfo(creature.displayID);

		if (display_info?.extendedDisplayInfoID > 0) {
			// character-model creature
			const extra = DBCreatureDisplayExtra.get_extra(display_info.extendedDisplayInfoID);
			if (!extra) {
				core.setToast('error', util.format('No extended display info found for creature %s.', creature.name), null, -1);
				return;
			}

			const chr_model_id = DBCharacterCustomization.get_chr_model_id(extra.DisplayRaceID, extra.DisplaySexID);
			if (chr_model_id === undefined) {
				core.setToast('error', util.format('No character model found for creature %s (race %d, sex %d).', creature.name, extra.DisplayRaceID, extra.DisplaySexID), null, -1);
				return;
			}

			const file_data_id = DBCharacterCustomization.get_model_file_data_id(chr_model_id);
			if (!file_data_id) {
				core.setToast('error', util.format('No model file found for creature %s.', creature.name), null, -1);
				return;
			}

			const file = await core.view.casc.getFile(file_data_id);
			const gl_context = core.view.creatureViewerContext?.gl_context;

			core.view.creatureViewerActiveType = 'm2';

			active_renderer = new M2RendererGL(file, gl_context, true, true);
			active_renderer.geosetKey = 'creatureViewerGeosets';
			await active_renderer.load();

			// apply customization geosets
			const geosets = core.view.creatureViewerGeosets;
			const customization_choices = DBCreatureDisplayExtra.get_customization_choices(display_info.extendedDisplayInfoID);
			character_appearance.apply_customization_geosets(geosets, customization_choices);
			active_renderer.updateGeosets();

			// resolve baked NPC texture
			let baked_npc_blp = null;
			const bake_id = extra.HDBakeMaterialResourcesID || extra.BakeMaterialResourcesID;
			if (bake_id > 0) {
				const bake_fdid = DBCharacterCustomization.get_texture_file_data_id(bake_id);
				if (bake_fdid) {
					try {
						const bake_data = await core.view.casc.getFile(bake_fdid);
						baked_npc_blp = new BLPFile(bake_data);
					} catch (e) {
						log.write('Failed to load baked NPC texture %d: %s', bake_fdid, e.message);
					}
				}
			}

			// apply customization textures + baked NPC texture
			const layout_id = DBCharacterCustomization.get_texture_layout_id(chr_model_id);
			await character_appearance.apply_customization_textures(
				active_renderer,
				customization_choices,
				layout_id,
				creature_chr_materials,
				baked_npc_blp
			);
			// load and apply equipment
			equipment_refresh_lock = true;
			is_character_model = true;
			creature_extra_info = extra;
			creature_layout_id = layout_id;
			creature_equipment = build_creature_equipment(display_info.extendedDisplayInfoID, creature);

			if (creature_equipment) {
				const checklist = build_equipment_checklist(creature_equipment);
				creature_equipment._checklist = checklist;
				core.view.creatureViewerEquipment = checklist;

				apply_creature_equipment_geosets(core);
				await apply_creature_equipment_textures(core);
			}

			await character_appearance.upload_textures_to_gpu(active_renderer, creature_chr_materials);

			if (creature_equipment)
				await apply_creature_equipment_models(core);

			core.view.creatureViewerAnims = modelViewerUtils.extract_animations(active_renderer);
			core.view.creatureViewerAnimSelection = 'none';

			active_file_data_id = file_data_id;
			active_creature = creature;
		} else {
			// standard creature model
			const file_data_id = DBCreatures.getFileDataIDByDisplayID(creature.displayID);
			if (!file_data_id) {
				core.setToast('error', util.format('No model data found for creature %s.', creature.name), null, -1);
				return;
			}

			const file = await core.view.casc.getFile(file_data_id);
			const gl_context = core.view.creatureViewerContext?.gl_context;

			const model_type = modelViewerUtils.detect_model_type(file);
			const file_name = listfile.getByID(file_data_id) ?? listfile.formatUnknownFile(file_data_id, modelViewerUtils.get_model_extension(model_type));

			if (model_type === modelViewerUtils.MODEL_TYPE_M2)
				core.view.creatureViewerActiveType = 'm2';
			else if (model_type === modelViewerUtils.MODEL_TYPE_WMO)
				core.view.creatureViewerActiveType = 'wmo';
			else
				core.view.creatureViewerActiveType = 'm3';

			active_renderer = modelViewerUtils.create_renderer(file, model_type, gl_context, core.view.config.modelViewerShowTextures, file_name);

			if (model_type === modelViewerUtils.MODEL_TYPE_M2)
				active_renderer.geosetKey = 'creatureViewerGeosets';
			else if (model_type === modelViewerUtils.MODEL_TYPE_WMO) {
				active_renderer.wmoGroupKey = 'creatureViewerWMOGroups';
				active_renderer.wmoSetKey = 'creatureViewerWMOSets';
			}

			await active_renderer.load();

			if (model_type === modelViewerUtils.MODEL_TYPE_M2) {
				const skin_list = [];
				for (const { id, label, display } of modelViewerUtils.get_skins(file_data_id, get_creature_displays(file_data_id), creature.displayID)) {
					skin_list.push({ id, label });
					active_skins.set(id, display);
				}

				core.view.creatureViewerSkins = skin_list;

				const matching_skin = skin_list.find(skin => active_skins.get(skin.id)?.ID === creature.displayID);
				core.view.creatureViewerSkinsSelection = matching_skin ? [matching_skin] : skin_list.slice(0, 1);

				core.view.creatureViewerAnims = modelViewerUtils.extract_animations(active_renderer);
				core.view.creatureViewerAnimSelection = 'none';
			}

			active_file_data_id = file_data_id;
			active_creature = creature;
		}

		const has_content = active_renderer.draw_calls?.length > 0 || active_renderer.groups?.length > 0;

		if (!has_content) {
			core.setToast('info', util.format('The model %s doesn\'t have any 3D data associated with it.', creature.name), null, 4000);
		} else {
			core.hideToast();

			if (core.view.creatureViewerAutoAdjust)
				requestAnimationFrame(() => core.view.creatureViewerContext?.fitCamera?.());
		}
	} catch (e) {
		if (e instanceof EncryptionError) {
			core.setToast('error', util.format('The model %s is encrypted with an unknown key (%s).', creature.name, e.key), null, -1);
			log.write('Failed to decrypt model %s (%s)', creature.name, e.key);
		} else {
			core.setToast('error', 'Unable to preview creature ' + creature.name, { 'View Log': () => log.openRuntimeLog() }, -1);
			log.write('Failed to open CASC file: %s', e.message);
		}
	} finally {
		equipment_refresh_lock = false;
	}
};

/**
 * Load a character-model creature that is not being previewed, so that it can be
 * exported with the same geosets and equipment models that a preview would have.
 * @param {object} core
 * @param {number} file_data_id
 * @param {object} extra - extended display info of the creature
 * @param {Array} customization_choices
 * @param {Map<number, { display_id: number, item_id?: number }>|null} equipment
 */
const load_export_character = async (core, file_data_id, extra, customization_choices, equipment) => {
	const character = { renderer: null, geosets: [], equipment_renderers: new Map(), collection_renderers: new Map() };
	const gl_context = core.view.creatureViewerContext.gl_context;

	character.renderer = new M2RendererGL(await core.view.casc.getFile(file_data_id), gl_context, false, false);
	await character.renderer.load();

	const skin = await character.renderer.m2.getSkin(0);
	character.geosets = skin.subMeshes.map(mesh => ({ id: mesh.submeshID, checked: true }));
	character_appearance.apply_customization_geosets(character.geosets, customization_choices);

	if (equipment) {
		apply_equipment_geosets(character.geosets, equipment, extra);

		for (const [slot_id, entry] of equipment) {
			const { attachments, collections } = await load_equipment_models(core, slot_id, entry, extra, character.renderer.bones);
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
 * @param {object} core
 * @param {number} display_id
 * @returns {number}
 */
const get_export_scale = (core, display_id) => {
	return core.view.config.modelsExportCreatureScale ? DBCreatures.getDisplayInfo(display_id)?.scale ?? 1 : 1;
};

const export_files = async (core, entries) => {
	const export_paths = core.openLastExportStream();
	const format = core.view.config.exportCreatureFormat;

	if (format === 'PNG' || format === 'CLIPBOARD') {
		if (active_file_data_id) {
			const canvas = document.getElementById('creature-preview').querySelector('canvas');
			const export_name = ExportHelper.sanitizeFilename(active_creature?.name ?? 'creature_' + active_file_data_id);
			await modelViewerUtils.export_preview(core, format, canvas, export_name, 'creatures');
		} else {
			core.setToast('error', 'The selected export option only works for model previews. Preview something first!', null, -1);
		}

		export_paths?.close();
		return;
	}

	const blend = format === 'BLEND' ? await BlendExporter.open() : null;
	if (format === 'BLEND' && blend === null) {
		export_paths?.close();
		return;
	}

	const casc = core.view.casc;
	const helper = new ExportHelper(entries.length, 'creature');
	helper.start();

	for (const entry of entries) {
		if (helper.isCancelled())
			break;

		const creature = typeof entry === 'object' ? entry : DBCreatureList.get_creature_by_id(entry);
		if (!creature)
			continue;

		const file_manifest = [];
		const creature_name = ExportHelper.sanitizeFilename(creature.name);

		const display_info = DBCreatures.getDisplayInfo(creature.displayID);

		if (display_info?.extendedDisplayInfoID > 0) {
			// character-model creature export
			try {
				const extra = DBCreatureDisplayExtra.get_extra(display_info.extendedDisplayInfoID);
				if (!extra) {
					helper.mark(creature_name, false, 'No extended display info found');
					continue;
				}

				const chr_model_id = DBCharacterCustomization.get_chr_model_id(extra.DisplayRaceID, extra.DisplaySexID);
				const file_data_id = chr_model_id !== undefined ? DBCharacterCustomization.get_model_file_data_id(chr_model_id) : undefined;
				if (!file_data_id) {
					helper.mark(creature_name, false, 'No character model found');
					continue;
				}

				const data = await casc.getFile(file_data_id);
				const file_name = listfile.getByID(file_data_id) ?? listfile.formatUnknownFile(file_data_id, '.m2');
				const export_path = ExportHelper.getExportPath('creatures/' + creature_name + '.m2');

				// creatures can share a model, but not their appearance
				const is_active = is_character_model && active_creature?.id === creature.id;

				if (format === 'RAW') {
					const exporter = new M2Exporter(data, [], file_data_id);
					await export_paths?.writeLine(export_path);
					await exporter.exportRaw(export_path, helper, file_manifest);
					helper.mark(creature_name, true);
				} else {
					const ext = modelViewerUtils.EXPORT_EXTENSIONS[format] ?? '.gltf';
					const final_path = ExportHelper.replaceExtension(export_path, ext);
					const equipment = is_active ? get_enabled_equipment() : build_creature_equipment(display_info.extendedDisplayInfoID, creature);
					const exporter = new M2Exporter(data, [get_cloak_texture(equipment)], file_data_id);
					exporter.setScale(get_export_scale(core, creature.displayID));

					let export_character = null;
					let apply_pose = false;

					// apply character textures if this is the active preview
					if (is_active) {
						for (const [texture_type, chr_material] of creature_chr_materials)
							exporter.addURITexture(texture_type, chr_material.getURI());

						exporter.setGeosetMask(core.view.creatureViewerGeosets);

						if (active_renderer && core.view.config.modelsExportApplyPose && (format === 'OBJ' || format === 'STL')) {
							const baked = active_renderer.getBakedGeometry();
							if (baked)
								exporter.setPosedGeometry(baked.vertices, baked.normals);

							// geometry is only posed while an animation is selected
							apply_pose = active_renderer.current_animation !== null;
						}
					} else {
						// build textures for export
						const export_materials = new Map();
						const customization_choices = DBCreatureDisplayExtra.get_customization_choices(display_info.extendedDisplayInfoID);
						const layout_id = DBCharacterCustomization.get_texture_layout_id(chr_model_id);

						let baked_npc_blp = null;
						const bake_id = extra.HDBakeMaterialResourcesID || extra.BakeMaterialResourcesID;
						if (bake_id > 0) {
							const bake_fdid = DBCharacterCustomization.get_texture_file_data_id(bake_id);
							if (bake_fdid) {
								try {
									const bake_data = await casc.getFile(bake_fdid);
									baked_npc_blp = new BLPFile(bake_data);
								} catch (e) {
									log.write('Failed to load baked NPC texture %d: %s', bake_fdid, e.message);
								}
							}
						}

						await character_appearance.apply_customization_textures(null, customization_choices, layout_id, export_materials, baked_npc_blp);

						// apply equipment textures for export
						if (equipment)
							await apply_equipment_textures(equipment, extra, layout_id, export_materials);

						for (const [texture_type, chr_material] of export_materials) {
							await chr_material.update();
							exporter.addURITexture(texture_type, chr_material.getURI());
						}

						character_appearance.dispose_materials(export_materials);

						export_character = await load_export_character(core, file_data_id, extra, customization_choices, equipment);
						exporter.setGeosetMask(export_character.geosets);
					}

					const mark_file_name = ExportHelper.getRelativeExport(final_path);
					let files = [final_path];

					try {
						add_equipment_to_export(exporter, format, export_character ?? {
							renderer: active_renderer,
							equipment_renderers: equipment_model_renderers,
							collection_renderers: collection_model_renderers
						}, equipment, apply_pose);

						if (format === 'BLEND')
							await blend.export(final_path, '.glb', helper, staged_path => exporter.exportAsGLTF(staged_path, helper, 'glb'));
						else if (format === 'OBJ')
							files = await exporter.exportAsOBJ(final_path, false, helper, file_manifest, core.view.config.modelsExportSplitGeosets) ?? files;
						else if (format === 'STL')
							await exporter.exportAsSTL(final_path, false, helper, file_manifest);
						else
							await exporter.exportAsGLTF(final_path, helper, format.toLowerCase());
					} finally {
						if (export_character)
							dispose_export_character(export_character);
					}

					for (const file of files)
						await export_paths?.writeLine('M2_' + format + ':' + file);

					helper.mark(mark_file_name, true);
				}
			} catch (e) {
				helper.mark(creature_name, false, e.message, e.stack);
			}

			continue;
		}

		const file_data_id = DBCreatures.getFileDataIDByDisplayID(creature.displayID);
		if (!file_data_id) {
			helper.mark(creature_name, false, 'No model data found');
			continue;
		}

		try {
			const data = await casc.getFile(file_data_id);
			const model_type = modelViewerUtils.detect_model_type(data);
			const file_ext = modelViewerUtils.get_model_extension(model_type);
			const file_name = listfile.getByID(file_data_id) ?? listfile.formatUnknownFile(file_data_id, file_ext);
			const export_path = ExportHelper.getExportPath('creatures/' + creature_name + file_ext);

			const is_active = file_data_id === active_file_data_id;

			const skins = model_type === modelViewerUtils.MODEL_TYPE_M2
				? modelViewerUtils.get_batch_skins(core, format, file_data_id, get_creature_displays(file_data_id), creature.displayID)
				: null;

			// other creatures with the same model start with their own skin, not that of the preview.
			const is_previewed = is_active && active_creature?.id === creature.id;
			const selected_skin = is_previewed
				? core.view.creatureViewerSkinsSelection[0]?.id
				: skins?.find(skin => skin.display.ID === creature.displayID)?.id;

			// skins are displays of their own, which can also have a different size.
			const shown_display = is_previewed ? active_skins.get(selected_skin)?.ID : undefined;

			const mark_name = await modelViewerUtils.export_model({
				core,
				data,
				file_data_id,
				file_name,
				format,
				export_path,
				helper,
				file_manifest,
				variant_textures: is_active ? selected_variant_texture_ids : [],
				geoset_mask: (skins ? is_previewed : is_active) ? core.view.creatureViewerGeosets : null,
				skins,
				selected_skin,
				scale: get_export_scale(core, shown_display ?? creature.displayID),
				wmo_group_mask: is_active ? core.view.creatureViewerWMOGroups : null,
				wmo_set_mask: is_active ? core.view.creatureViewerWMOSets : null,
				active_renderer: is_active ? active_renderer : null,
				export_paths,
				blend
			});

			helper.mark(mark_name, true);
		} catch (e) {
			helper.mark(creature_name, false, e.message, e.stack);
		}
	}

	await blend?.close();
	helper.finish();
	export_paths?.close();
};

module.exports = {
	register() {
		this.registerNavButton('Creatures', 'nessy.svg', InstallType.CASC);
	},

	template: `
		<div class="tab list-tab" id="tab-creatures">
			<div class="list-container">
				<component :is="$components.Listbox" v-model:selection="$core.view.selectionCreatures" v-model:filter="$core.view.userInputFilterCreatures" :items="$core.view.listfileCreatures" :keyinput="true" :regex="$core.view.config.regexFilters" :copymode="$core.view.config.copyMode" :pasteselection="$core.view.config.pasteSelection" :copytrimwhitespace="$core.view.config.removePathSpacesCopy" :includefilecount="true" unittype="creature" persistscrollkey="creatures" @contextmenu="handle_listbox_context"></component>
				<component :is="$components.ContextMenu" :node="$core.view.contextMenus.nodeListbox" v-slot:default="context" @close="$core.view.contextMenus.nodeListbox = null">
					<span @click.self="copy_creature_names(context.node.selection)">Copy name{{ context.node.count > 1 ? 's' : '' }}</span>
					<span @click.self="copy_creature_ids(context.node.selection)">Copy ID{{ context.node.count > 1 ? 's' : '' }}</span>
				</component>
			</div>
			<div class="filter">
				<div class="regex-info" v-if="$core.view.config.regexFilters" :title="$core.view.regexTooltip">Regex Enabled</div>
				<input type="text" v-model="$core.view.userInputFilterCreatures" placeholder="Filter creatures..."/>
			</div>
			<div class="preview-container">
				<component :is="$components.ResizeLayer" @resize="$core.view.onTextureRibbonResize" id="texture-ribbon" v-if="$core.view.config.modelViewerShowTextures && $core.view.textureRibbonStack.length > 0">
					<div id="texture-ribbon-prev" v-if="$core.view.textureRibbonPage > 0" @click.self="$core.view.textureRibbonPage--"></div>
					<div v-for="slot in $core.view.textureRibbonDisplay" :title="slot.displayName" :style="{ backgroundImage: 'url(' + slot.src + ')' }" class="slot" @click="$core.view.contextMenus.nodeTextureRibbon = slot"></div>
					<div id="texture-ribbon-next" v-if="$core.view.textureRibbonPage < $core.view.textureRibbonMaxPages - 1" @click.self="$core.view.textureRibbonPage++"></div>
					<component :is="$components.ContextMenu" :node="$core.view.contextMenus.nodeTextureRibbon" v-slot:default="context" @close="$core.view.contextMenus.nodeTextureRibbon = null">
						<span @click.self="preview_texture(context.node)">Preview {{ context.node.displayName }}</span>
						<span v-if="context.node.fileDataID" @click.self="export_ribbon_texture(context.node.fileDataID, context.node.displayName)">Export {{ context.node.displayName }}</span>
						<span v-if="context.node.fileDataID" @click.self="$core.view.copyToClipboard(context.node.fileDataID)">Copy file data ID to clipboard</span>
						<span @click.self="$core.view.copyToClipboard(context.node.displayName)">Copy texture name to clipboard</span>
					</component>
				</component>
				<div id="creature-texture-preview" v-if="$core.view.creatureTexturePreviewURL.length > 0" class="preview-background">
					<div id="creature-texture-preview-toast" @click="$core.view.creatureTexturePreviewURL = ''">Close Preview</div>
					<div class="image" :style="{ 'max-width': $core.view.creatureTexturePreviewWidth + 'px', 'max-height': $core.view.creatureTexturePreviewHeight + 'px' }">
						<div class="image" :style="{ 'background-image': 'url(' + $core.view.creatureTexturePreviewURL + ')' }"></div>
						<div class="uv-overlay" v-if="$core.view.creatureTexturePreviewUVOverlay" :style="{ 'background-image': 'url(' + $core.view.creatureTexturePreviewUVOverlay + ')' }"></div>
					</div>
					<div id="uv-layer-buttons" v-if="$core.view.creatureViewerUVLayers.length > 0">
						<button
							v-for="layer in $core.view.creatureViewerUVLayers"
							:key="layer.name"
							:class="{ active: layer.active }"
							@click="toggle_uv_layer(layer.name)"
							class="uv-layer-button"
						>
							{{ layer.name }}
						</button>
					</div>
				</div>
				<div class="preview-background" id="creature-preview">
					<input v-if="$core.view.config.modelViewerShowBackground" type="color" id="background-color-input" v-model="$core.view.config.modelViewerBackgroundColor" title="Click to change background color"/>
					<component :is="$components.ModelViewerGL" v-if="$core.view.creatureViewerContext" :context="$core.view.creatureViewerContext"></component>
					<div v-if="$core.view.creatureViewerAnims && $core.view.creatureViewerAnims.length > 0 && !$core.view.creatureTexturePreviewURL" class="preview-dropdown-overlay">
						<select v-model="$core.view.creatureViewerAnimSelection">
							<option v-for="animation in $core.view.creatureViewerAnims" :key="animation.id" :value="animation.id">
								{{ animation.label }}
							</option>
						</select>
						<div v-if="$core.view.creatureViewerAnimSelection !== 'none'" class="anim-controls">
							<button class="anim-btn anim-step-left" :class="{ disabled: !$core.view.creatureViewerAnimPaused }" @click="step_animation(-1)" title="Previous frame"></button>
							<button class="anim-btn" :class="$core.view.creatureViewerAnimPaused ? 'anim-play' : 'anim-pause'" @click="toggle_animation_pause()" :title="$core.view.creatureViewerAnimPaused ? 'Play' : 'Pause'"></button>
							<button class="anim-btn anim-step-right" :class="{ disabled: !$core.view.creatureViewerAnimPaused }" @click="step_animation(1)" title="Next frame"></button>
							<div class="anim-scrubber" @mousedown="start_scrub" @mouseup="end_scrub">
								<input type="range" min="0" :max="$core.view.creatureViewerAnimFrameCount - 1" :value="$core.view.creatureViewerAnimFrame" @input="seek_animation($event.target.value)" />
								<div class="anim-frame-display">{{ $core.view.creatureViewerAnimFrame }}</div>
							</div>
						</div>
					</div>
				</div>
			</div>
			<div class="preview-controls">
				<component :is="$components.MenuButton" :options="$core.view.menuButtonCreatures" :default="$core.view.config.exportCreatureFormat" @change="$core.view.config.exportCreatureFormat = $event" class="upward" :disabled="$core.view.isBusy" @click="export_creatures"></component>
			</div>
			<div id="creature-sidebar" class="sidebar">
				<span class="header">Preview</span>
				<label class="ui-checkbox" title="Automatically preview a creature when selecting it">
					<input type="checkbox" v-model="$core.view.config.creatureAutoPreview"/>
					<span>Auto Preview</span>
				</label>
				<label class="ui-checkbox" title="Automatically adjust camera when selecting a new creature">
					<input type="checkbox" v-model="$core.view.creatureViewerAutoAdjust"/>
					<span>Auto Camera</span>
				</label>
				<label class="ui-checkbox" title="Show a grid in the 3D viewport">
					<input type="checkbox" v-model="$core.view.config.modelViewerShowGrid"/>
					<span>Show Grid</span>
				</label>
				<label class="ui-checkbox" title="Render the preview model as a wireframe">
					<input type="checkbox" v-model="$core.view.config.modelViewerWireframe"/>
					<span>Show Wireframe</span>
				</label>
				<label class="ui-checkbox" title="Show the model's bone structure">
					<input type="checkbox" v-model="$core.view.config.modelViewerShowBones"/>
					<span>Show Bones</span>
				</label>
				<label class="ui-checkbox" title="Show model textures in the preview pane">
					<input type="checkbox" v-model="$core.view.config.modelViewerShowTextures"/>
					<span>Show Textures</span>
				</label>
				<label class="ui-checkbox" title="Show a background color in the 3D viewport">
					<input type="checkbox" v-model="$core.view.config.modelViewerShowBackground"/>
					<span>Show Background</span>
				</label>
				<span class="header">Export</span>
				<label class="ui-checkbox" title="Include textures when exporting models">
					<input type="checkbox" v-model="$core.view.config.modelsExportTextures"/>
					<span>Textures</span>
				</label>
				<label v-if="$core.view.config.modelsExportTextures" class="ui-checkbox" title="Include alpha channel in exported model textures">
					<input type="checkbox" v-model="$core.view.config.modelsExportAlpha"/>
					<span>Texture Alpha</span>
				</label>
				<label v-if="['GLTF', 'GLB', 'BLEND'].includes($core.view.config.exportCreatureFormat) && $core.view.creatureViewerActiveType === 'm2'" class="ui-checkbox" title="Include animations in export">
					<input type="checkbox" v-model="$core.view.config.modelsExportAnimations"/>
					<span>Export animations</span>
				</label>
				<label v-if="['GLTF', 'GLB', 'BLEND'].includes($core.view.config.exportCreatureFormat) && $core.view.creatureViewerActiveType === 'm2'" class="ui-checkbox" title="Include points where weapons, armor and effects are attached">
					<input type="checkbox" v-model="$core.view.config.modelsExportAttachments"/>
					<span>Export attachment points</span>
				</label>
				<label v-if="['GLTF', 'GLB', 'BLEND'].includes($core.view.config.exportCreatureFormat) && $core.view.creatureViewerActiveType === 'm2'" class="ui-checkbox" title="Include the cameras which the game uses for portraits of the model">
					<input type="checkbox" v-model="$core.view.config.modelsExportCameras"/>
					<span>Export cameras</span>
				</label>
				<label v-if="['GLTF', 'GLB', 'BLEND'].includes($core.view.config.exportCreatureFormat) && $core.view.creatureViewerActiveType === 'm2'" class="ui-checkbox" title="Include points with the settings of particle effects, for recreating them in Blender">
					<input type="checkbox" v-model="$core.view.config.modelsExportParticles"/>
					<span>Export particle emitters</span>
				</label>
				<label v-if="['GLTF', 'GLB', 'BLEND'].includes($core.view.config.exportCreatureFormat) && $core.view.creatureViewerActiveType === 'm2'" class="ui-checkbox" title="Export creatures with their size in the game, rather than that of the model">
					<input type="checkbox" v-model="$core.view.config.modelsExportCreatureScale"/>
					<span>Export creature size</span>
				</label>
				<label v-if="$core.view.config.exportCreatureFormat === 'BLEND' && $core.view.config.modelsExportTextures && $core.view.creatureViewerActiveType === 'm2'" class="ui-checkbox" title="Include every skin of the model and its geosets in one file, with a menu in Blender to choose between them">
					<input type="checkbox" v-model="$core.view.config.modelsExportBatchBlends"/>
					<span>Batch Blends</span>
				</label>
				<label v-if="($core.view.config.exportCreatureFormat === 'OBJ' || $core.view.config.exportCreatureFormat === 'STL') && $core.view.creatureViewerActiveType === 'm2'" class="ui-checkbox" title="Apply current animation pose to exported geometry">
					<input type="checkbox" v-model="$core.view.config.modelsExportApplyPose"/>
					<span>Apply pose</span>
				</label>
				<label v-if="$core.view.config.exportCreatureFormat === 'OBJ' && $core.view.creatureViewerActiveType === 'm2'" class="ui-checkbox" title="Export each geoset as a separate OBJ file">
					<input type="checkbox" v-model="$core.view.config.modelsExportSplitGeosets"/>
					<span>Split Geosets</span>
				</label>
				<template v-if="$core.view.creatureViewerActiveType === 'm2'">
					<template v-if="$core.view.creatureViewerEquipment.length > 0">
						<span class="header">Equipment</span>
						<component :is="$components.FilteredCheckboxlist" :items="$core.view.creatureViewerEquipment"></component>
					</template>
					<template v-if="$core.view.creatureViewerGeosets.length > 0">
						<span class="header">Geosets</span>
						<component :is="$components.FilteredCheckboxlist" :items="$core.view.creatureViewerGeosets"></component>
					</template>
					<template v-if="$core.view.config.modelsExportTextures && $core.view.creatureViewerSkins.length > 0">
						<span class="header">Skins</span>
						<component :is="$components.Listboxb" :items="$core.view.creatureViewerSkins" v-model:selection="$core.view.creatureViewerSkinsSelection" :single="true"></component>
					</template>
				</template>
				<template v-if="$core.view.creatureViewerActiveType === 'wmo'">
					<span class="header">WMO Groups</span>
					<component :is="$components.FilteredCheckboxlist" :items="$core.view.creatureViewerWMOGroups"></component>
					<span class="header">Doodad Sets</span>
					<component :is="$components.Checkboxlist" :items="$core.view.creatureViewerWMOSets"></component>
				</template>
			</div>
		</div>
	`,

	methods: {
		async initialize() {
			this.$core.showLoadingScreen(8);

			await this.$core.progressLoadingScreen('Loading model file data...');
			await DBModelFileData.initializeModelFileData();

			await this.$core.progressLoadingScreen('Loading creature data...');
			await DBCreatures.initializeCreatureData();

			await this.$core.progressLoadingScreen('Loading character customization data...');
			await DBCharacterCustomization.ensureInitialized();

			await this.$core.progressLoadingScreen('Loading creature display extras...');
			await DBCreatureDisplayExtra.ensureInitialized();

			await this.$core.progressLoadingScreen('Loading NPC equipment data...');
			await DBNpcEquipment.ensureInitialized();

			await this.$core.progressLoadingScreen('Loading item display data...');
			await DBItemModels.ensureInitialized();
			await DBItemGeosets.ensureInitialized();
			await DBItemCharTextures.ensureInitialized();

			await this.$core.progressLoadingScreen('Loading item cache...');
			await DBItems.ensureInitialized();

			await this.$core.progressLoadingScreen('Loading creature list...');
			await DBCreatureList.initialize_creature_list();

			const creatures = DBCreatureList.get_all_creatures();
			const entries = [];

			for (const [id, creature] of creatures)
				entries.push(`${creature.name} [${id}]`);

			entries.sort((a, b) => {
				const name_a = a.replace(/\s+\[\d+\]$/, '').toLowerCase();
				const name_b = b.replace(/\s+\[\d+\]$/, '').toLowerCase();
				return name_a.localeCompare(name_b);
			});

			this.$core.view.listfileCreatures = entries;

			if (!this.$core.view.creatureViewerContext) {
				this.$core.view.creatureViewerContext = Object.seal({
					getActiveRenderer: () => active_renderer,
					getEquipmentRenderers: () => equipment_model_renderers,
					getCollectionRenderers: () => collection_model_renderers,
					gl_context: null,
					fitCamera: null
				});
			}

			this.$core.hideLoadingScreen();
		},

		handle_listbox_context(data) {
			listboxContext.handle_context_menu(data);
		},

		copy_creature_names(selection) {
			const names = selection.map(entry => {
				if (typeof entry === 'string') {
					const match = entry.match(/^(.+)\s+\[(\d+)\]$/);
					return match ? match[1] : entry;
				}
				return entry.name || entry;
			});
			nw.Clipboard.get().set(names.join('\n'), 'text');
		},

		copy_creature_ids(selection) {
			const ids = selection.map(entry => {
				if (typeof entry === 'string') {
					const match = entry.match(/\[(\d+)\]$/);
					return match ? match[1] : '';
				}
				return entry.id?.toString() || '';
			}).filter(id => id);
			nw.Clipboard.get().set(ids.join('\n'), 'text');
		},

		async preview_texture(slot) {
			const state = modelViewerUtils.create_view_state(this.$core, 'creature');

			// the skin of a character is composed of several textures, rather than being a file
			if (slot.fileDataID)
				await modelViewerUtils.preview_texture_by_id(this.$core, state, active_renderer, slot.fileDataID, slot.displayName);
			else
				modelViewerUtils.preview_ribbon_image(state, active_renderer, slot);
		},

		async export_ribbon_texture(file_data_id, display_name) {
			await textureExporter.exportSingleTexture(file_data_id);
		},

		toggle_uv_layer(layer_name) {
			const state = modelViewerUtils.create_view_state(this.$core, 'creature');
			modelViewerUtils.toggle_uv_layer(state, active_renderer, layer_name);
		},

		async export_creatures() {
			const user_selection = this.$core.view.selectionCreatures;
			if (user_selection.length === 0) {
				this.$core.setToast('info', 'You didn\'t select any creatures to export; you should do that first.');
				return;
			}

			const creature_items = user_selection.map(entry => {
				if (typeof entry === 'string') {
					const match = entry.match(/\[(\d+)\]$/);
					if (match)
						return DBCreatureList.get_creature_by_id(parseInt(match[1]));
				}
				return entry;
			}).filter(item => item);

			await export_files(this.$core, creature_items);
		},

		toggle_animation_pause() {
			if (!active_renderer)
				return;

			const state = modelViewerUtils.create_view_state(this.$core, 'creature');
			const paused = !state.animPaused;
			state.animPaused = paused;
			active_renderer.set_animation_paused(paused);
		},

		step_animation(delta) {
			const state = modelViewerUtils.create_view_state(this.$core, 'creature');
			if (!state.animPaused || !active_renderer)
				return;

			active_renderer.step_animation_frame(delta);
			state.animFrame = active_renderer.get_animation_frame();
		},

		seek_animation(frame) {
			const state = modelViewerUtils.create_view_state(this.$core, 'creature');
			if (!active_renderer)
				return;

			active_renderer.set_animation_frame(parseInt(frame));
			state.animFrame = parseInt(frame);
		},

		start_scrub() {
			const state = modelViewerUtils.create_view_state(this.$core, 'creature');
			this._was_paused_before_scrub = state.animPaused;
			if (!this._was_paused_before_scrub) {
				state.animPaused = true;
				active_renderer?.set_animation_paused?.(true);
			}
		},

		end_scrub() {
			const state = modelViewerUtils.create_view_state(this.$core, 'creature');
			if (!this._was_paused_before_scrub) {
				state.animPaused = false;
				active_renderer?.set_animation_paused?.(false);
			}
		}
	},

	async mounted() {
		await this.initialize();

		this.$core.view.$watch('creatureViewerSkinsSelection', async selection => {
			if (!active_renderer || active_skins.size === 0)
				return;

			const selected = selection[0];
			if (!selected)
				return;

			const display = active_skins.get(selected.id);

			modelViewerUtils.apply_skin_geosets(this.$core.view.creatureViewerGeosets, display);

			if (display.textures.length > 0)
				selected_variant_texture_ids = [...display.textures];

			active_renderer.applyReplaceableTextures(display);
		});

		const state = modelViewerUtils.create_view_state(this.$core, 'creature');

		this.$core.view.$watch('creatureViewerAnimSelection', async selected_animation_id => {
			if (this.$core.view.creatureViewerAnims.length === 0)
				return;

			await modelViewerUtils.handle_animation_change(
				active_renderer,
				state,
				selected_animation_id
			);
		});

		this.$core.view.$watch('selectionCreatures', async selection => {
			if (!this.$core.view.config.creatureAutoPreview)
				return;

			const first = selection[0];
			if (!first || this.$core.view.isBusy)
				return;

			let creature_id;
			if (typeof first === 'string') {
				const match = first.match(/\[(\d+)\]$/);
				if (match)
					creature_id = parseInt(match[1]);
			}

			if (!creature_id)
				return;

			const creature = DBCreatureList.get_creature_by_id(creature_id);
			if (creature)
				preview_creature(this.$core, creature);
		});

		this.$core.view.$watch('creatureViewerEquipment', async () => {
			if (equipment_refresh_lock || !active_renderer || !is_character_model || !creature_equipment)
				return;

			await refresh_creature_equipment(this.$core);
		}, { deep: true });

		this.$core.events.on('toggle-uv-layer', (layer_name) => {
			const state = modelViewerUtils.create_view_state(this.$core, 'creature');
			modelViewerUtils.toggle_uv_layer(state, active_renderer, layer_name);
		});
	},

	getActiveRenderer: () => active_renderer
};
