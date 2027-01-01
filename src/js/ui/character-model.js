/*!
	Part of wow.export (https://github.com/Kruithne/wow.export), License: MIT
	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */

// Characters as they are exported, which does not depend on a tab. They are made from the model
// of a race with customizations and equipment, which is the same for players and many NPCs.
const core = require('../core');
const log = require('../log');
const recorder = require('../export-recorder');
const M2RendererGL = require('../3D/renderers/M2RendererGL');
const FaceShape = require('../3D/FaceShape');
const BONELoader = require('../3D/loaders/BONELoader');
const CharMaterialRenderer = require('../3D/renderers/CharMaterialRenderer');
const M2Exporter = require('../3D/exporters/M2Exporter');
const CharacterExporter = require('../3D/exporters/CharacterExporter');

const DBCharacterCustomization = require('../db/caches/DBCharacterCustomization');
const DBItemModels = require('../db/caches/DBItemModels');
const DBItemDisplayInfoModelMatRes = require('../db/caches/DBItemDisplayInfoModelMatRes');
const DBItemGeosets = require('../db/caches/DBItemGeosets');
const DBItemCharTextures = require('../db/caches/DBItemCharTextures');
const DBItems = require('../db/caches/DBItems');
const DBGuildTabard = require('../db/caches/DBGuildTabard');
const { get_attachment_id, get_slot_layer, ATTACHMENT_ID, SHOULDER_SLOT_L, SHOULDER_SLOT_R } = require('../wow/EquipmentSlots');
const character_appearance = require('./character-appearance');
const custom_geosets = require('./custom-geosets');

/**
 * Who wears equipment, as many items are different for each race and sex.
 * @typedef {object} Wearer
 * @property {number} race_id
 * @property {number} sex - 0 is male, 1 is female
 * @property {number} [class_id] - A few items leave room for the tattoos of demon hunters
 */

/**
 * @typedef {object} EquipmentEntry
 * @property {number} display_id
 * @property {number} [item_id] - NPCs often have equipment which is not an item
 * @property {number} [modifier_id] - Version of the item
 * @property {'left'|'right'} [side] - Of the shoulders. Both of them if left out
 */

/**
 * What a character is made of.
 * @typedef {object} CharacterLook
 * @property {number} file_data_id - Model of its race
 * @property {number} layout_id - Which parts its skin consists of
 * @property {Wearer} wearer
 * @property {Array<{ optionID: number, choiceID: number }>} customization_choices
 * @property {Map<number, EquipmentEntry>|null} equipment - By slot
 * @property {BLPFile|null} [baked_texture] - Skin to use in place of the one made from its customizations
 * @property {object} [guild_tabard] - What is on its guild tabard
 * @property {CustomGeoset[]} [custom_geosets] - What the user has changed by hand, see custom-geosets.js
 */

// CG constants from DBItemGeosets
const CG = DBItemGeosets.CG;

const SLOT_MAIN_HAND = 16;
const SLOT_OFF_HAND = 17;
const SLOT_TABARD = 19;

// slot id to geoset group mapping for collection models
const SLOT_TO_GEOSET_GROUPS = {
	1: [{ group_index: 0, char_geoset: CG.HELM }, { group_index: 1, char_geoset: CG.SKULL }],
	5: [{ group_index: 0, char_geoset: CG.SLEEVES }, { group_index: 1, char_geoset: CG.CHEST }, { group_index: 2, char_geoset: CG.TROUSERS }, { group_index: 3, char_geoset: CG.TORSO }, { group_index: 4, char_geoset: CG.ARM_UPPER }],
	6: [{ group_index: 0, char_geoset: CG.BELT }],
	7: [{ group_index: 0, char_geoset: CG.PANTS }, { group_index: 1, char_geoset: CG.KNEEPADS }, { group_index: 2, char_geoset: CG.TROUSERS }],
	8: [{ group_index: 0, char_geoset: CG.BOOTS }, { group_index: 1, char_geoset: CG.FEET }],
	9: [{ group_index: 0, char_geoset: CG.HAND_ATTACHMENT }],
	10: [{ group_index: 0, char_geoset: CG.GLOVES }, { group_index: 1, char_geoset: CG.HAND_ATTACHMENT }],
	15: [{ group_index: 0, char_geoset: CG.CLOAK }]
};

const SHOULDER_SIDES = { [SHOULDER_SLOT_L]: 'left', [SHOULDER_SLOT_R]: 'right' };

const DEFAULT_GUILD_TABARD = { background: 0, border_style: 0, border_color: 0, emblem_design: 0, emblem_color: 0 };

// upper and lower torso
const TABARD_SECTIONS = [3, 4];

/**
 * Get the equipment of a character from the items that it wears.
 * @param {Object<number, number>} items - Item ids by slot
 * @param {Object<number, number>} [versions] - Modifier ids by slot
 * @returns {Map<number, EquipmentEntry>}
 */
const get_item_equipment = (items, versions = {}) => {
	const equipment = new Map();
	for (const [key, item_id] of Object.entries(items)) {
		const slot_id = Number(key);
		const modifier_id = versions[slot_id];
		equipment.set(slot_id, { display_id: DBItemModels.getDisplayId(item_id, modifier_id), item_id, modifier_id, side: SHOULDER_SIDES[slot_id] });
	}

	return equipment;
};

/**
 * Get the texture of the equipped cloak, which is a geoset of the character model.
 * @param {Map<number, EquipmentEntry>|null} equipment
 * @returns {number|undefined}
 */
const get_cloak_texture = (equipment) => {
	return DBItemDisplayInfoModelMatRes.getCloakTexture(equipment?.get(15)?.display_id);
};

const hide_geoset_group = (geosets, group) => {
	const base = group * 100;
	for (const geoset of geosets) {
		if (geoset.id >= base + 1 && geoset.id <= base + 99)
			geoset.checked = false;
	}
};

/**
 * Apply equipment geosets to the geosets of a character model.
 * @param {Array<{ id: number, checked: boolean }>} geosets
 * @param {Map<number, EquipmentEntry>} equipment
 * @param {Wearer|null} wearer
 */
const apply_equipment_geosets = (geosets, equipment, wearer) => {
	const slot_display_map = new Map();
	for (const [slot_id, entry] of equipment) {
		if (slot_id <= SLOT_TABARD)
			slot_display_map.set(slot_id, entry.display_id);
	}

	if (slot_display_map.size === 0)
		return;

	const equipment_geosets = DBItemGeosets.calculateEquipmentGeosetsByDisplay(slot_display_map);
	const affected_groups = DBItemGeosets.getAffectedCharGeosetsByDisplay(slot_display_map);

	for (const char_geoset of affected_groups) {
		hide_geoset_group(geosets, char_geoset);

		const value = equipment_geosets.get(char_geoset);
		if (value !== undefined) {
			const target_geoset_id = char_geoset * 100 + value;
			for (const geoset of geosets) {
				if (geoset.id === target_geoset_id)
					geoset.checked = true;
			}
		}
	}

	// helmets hide hair, ears and others
	const head_entry = equipment.get(1);
	if (head_entry && wearer) {
		for (const char_geoset of DBItemGeosets.getHelmetHideGeosetsByDisplayId(head_entry.display_id, wearer.race_id, wearer.sex))
			hide_geoset_group(geosets, char_geoset);
	}
};

/**
 * Get which layer of the skin the textures of items belong to, for each section of the body.
 * @param {number} layout_id
 * @returns {Map<number, object>}
 */
const get_layers_by_section = (layout_id) => {
	const texture_layer_map = DBCharacterCustomization.get_model_texture_layer_map();
	const layers = [...texture_layer_map].filter(([key]) => key.startsWith(layout_id + '-')).map(([, layer]) => layer);
	const base_layer = layers.find(layer => layer.TextureSectionTypeBitMask === -1 && layer.TextureType === 1);

	const layers_by_section = new Map();
	for (let section_type = 0; section_type < 9; section_type++) {
		const layer = layers.find(layer => layer.TextureSectionTypeBitMask !== -1 && ((1 << section_type) & layer.TextureSectionTypeBitMask)) ?? base_layer;
		if (layer)
			layers_by_section.set(section_type, layer);
	}

	return layers_by_section;
};

/**
 * Get the textures of a guild tabard, which are put together from its background, emblem and border.
 * @param {number} item_id
 * @param {object} guild_tabard
 * @returns {Array<{ section: number, fileDataID: number, target: number }>}
 */
const get_guild_tabard_textures = (item_id, guild_tabard) => {
	const tier = DBGuildTabard.getTabardTier(item_id);

	return TABARD_SECTIONS.flatMap(section => [
		{ section, target: section, fileDataID: DBGuildTabard.getBackgroundFDID(tier, section, guild_tabard.background) },
		{ section, target: section + 10, fileDataID: DBGuildTabard.getEmblemFDID(section, guild_tabard.emblem_design, guild_tabard.emblem_color) },
		{ section, target: section + 20, fileDataID: DBGuildTabard.getBorderFDID(tier, section, guild_tabard.border_style, guild_tabard.border_color) }
	]).filter(texture => texture.fileDataID);
};

/**
 * Draw the textures of equipment onto the skin of a character model.
 * @param {Map<number, EquipmentEntry>} equipment
 * @param {Wearer|null} wearer
 * @param {number} layout_id
 * @param {Map<number, CharMaterialRenderer>} chr_materials - materials by texture type (mutated)
 * @param {object} [guild_tabard]
 */
const apply_equipment_textures = async (equipment, wearer, layout_id, chr_materials, guild_tabard = DEFAULT_GUILD_TABARD) => {
	const sections = DBCharacterCustomization.get_texture_sections(layout_id);
	if (!sections || equipment.size === 0)
		return;

	const section_by_type = new Map(sections.map(section => [section.SectionType, section]));
	const layers_by_section = get_layers_by_section(layout_id);

	const add_texture = async (slot_id, { section: section_type, target = section_type, fileDataID }, get_blend_mode) => {
		const section = section_by_type.get(section_type);
		const layer = layers_by_section.get(section_type);
		if (!section || !layer)
			return;

		const chr_model_material = DBCharacterCustomization.get_model_material(layout_id, layer.TextureType);
		if (!chr_model_material)
			return;

		let chr_material = chr_materials.get(chr_model_material.TextureType);
		if (chr_material === undefined) {
			chr_material = new CharMaterialRenderer(chr_model_material.TextureType, chr_model_material.Width, chr_model_material.Height);
			chr_materials.set(chr_model_material.TextureType, chr_material);
			await chr_material.init();
		}

		const item_material = { ChrModelTextureTargetID: (get_slot_layer(slot_id) * 100) + target, FileDataID: fileDataID };
		await chr_material.setTextureTarget(item_material, section, chr_model_material, { ...layer, BlendMode: get_blend_mode(layer.BlendMode) }, true);
	};

	const is_guild_tabard = entry => entry.item_id !== undefined && DBGuildTabard.isGuildTabard(entry.item_id);

	for (const [slot_id, entry] of equipment) {
		if (is_guild_tabard(entry))
			continue;

		// item textures overlay the skin; none/blit straight-copy would
		// erase the body where the texture is transparent (e.g. sleeves),
		// so force alpha compositing for those layers
		const get_blend_mode = blend_mode => (blend_mode === 0 || blend_mode === 1) ? 15 : blend_mode;
		for (const texture of DBItemCharTextures.getTexturesByDisplayId(entry.display_id, wearer?.race_id, wearer?.sex, wearer?.class_id) ?? [])
			await add_texture(slot_id, texture, get_blend_mode);
	}

	const tabard = equipment.get(SLOT_TABARD);
	if (tabard && is_guild_tabard(tabard)) {
		for (const texture of get_guild_tabard_textures(tabard.item_id, guild_tabard))
			await add_texture(SLOT_TABARD, texture, () => 1);
	}
};

/**
 * Load the 3D models of an equipped item.
 * Attachment models follow a single bone, collection models share the character skeleton.
 * @param {GLContext} [gl_context]
 * @param {number} slot_id
 * @param {EquipmentEntry} entry
 * @param {Wearer|null} wearer
 * @param {Array} bones - bones of the character model
 * @returns {Promise<{ attachments: Array<{ renderer: M2RendererGL, attachment_id: number }>, collections: M2RendererGL[] }>}
 */
const load_equipment_models = async (gl_context, slot_id, entry, wearer, bones) => {
	const attachments = [];
	const collections = [];

	const display = DBItemModels.getDisplayData(entry.display_id, wearer?.race_id, wearer?.sex, entry.side);
	if (!gl_context || !display?.models)
		return { attachments, collections };

	const is_hand = slot_id === SLOT_MAIN_HAND || slot_id === SLOT_OFF_HAND;
	const is_bow = slot_id === SLOT_MAIN_HAND && entry.item_id && DBItems.isItemBow(entry.item_id);
	const is_shield = slot_id === SLOT_OFF_HAND && entry.item_id && DBItems.isItemShield(entry.item_id);

	for (let i = 0; i < display.models.length; i++) {
		const file_data_id = display.models[i];
		let attachment_id = get_attachment_id(slot_id, display.modelIndices[i], display.modelTypes[i]);
		const is_attachment = attachment_id !== undefined;

		// a few swords have the same model twice, but there is only one for each hand
		if (is_hand && !is_attachment)
			continue;

		// bows held in left hand
		if (is_bow && attachment_id === ATTACHMENT_ID.HAND_RIGHT)
			attachment_id = ATTACHMENT_ID.HAND_LEFT;

		// shields are worn on the arm
		if (is_shield && attachment_id === ATTACHMENT_ID.HAND_LEFT)
			attachment_id = ATTACHMENT_ID.SHIELD;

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
				attachments.push({ renderer, attachment_id });
			else
				collections.push(renderer);

			log.write('Loaded %s model %d for slot %d', is_attachment ? 'attachment' : 'collection', file_data_id, slot_id);
		} catch (e) {
			recorder.warn('Failed to load equipment model %d: %s', file_data_id, e.message);
		}
	}

	return { attachments, collections };
};

/**
 * Get the model to use for customizations, as a few of them need another one, such as for orcs
 * which stand upright.
 * @param {Array<{ choiceID: number }>} choices
 * @param {number} file_data_id - Model of the race
 * @returns {number}
 */
const get_customized_model = (choices, file_data_id) => {
	for (const { choiceID } of choices) {
		const other_file_data_id = DBCharacterCustomization.get_choice_cond_model_file_data_id(choiceID);
		if (other_file_data_id !== undefined)
			return other_file_data_id;
	}

	return file_data_id;
};

/**
 * Get customizations which are not part of the model of the race, such as horns of demon hunters
 * and limbs of mechagnomes. A choice can consist of several, and several can share a model.
 * @param {Array<{ choiceID: number }>} choices
 * @returns {Map<number, Set<number>>} visible geosets by file data id
 */
const get_parts = (choices) => {
	const active_choice_ids = new Set(choices.map(({ choiceID }) => choiceID));
	const parts = new Map();

	for (const { choiceID } of choices) {
		for (const { FileDataID, geoset } of DBCharacterCustomization.get_skinned_model_for_choice(choiceID, active_choice_ids) ?? []) {
			if (!parts.has(FileDataID))
				parts.set(FileDataID, new Set());

			parts.get(FileDataID).add(geoset);
		}
	}

	return parts;
};

/**
 * Hide what the model of a race has in place of parts, as both would be visible otherwise.
 * @param {Array<{ id: number, checked: boolean }>} geosets
 * @param {Array<{ choiceID: number }>} choices
 */
const hide_replaced_geosets = (geosets, choices) => {
	const active_choice_ids = new Set(choices.map(({ choiceID }) => choiceID));
	const groups = new Set();

	for (const { choiceID } of choices) {
		for (const { geoset_group } of DBCharacterCustomization.get_skinned_model_for_choice(choiceID, active_choice_ids) ?? [])
			groups.add(geoset_group);
	}

	for (const group of groups)
		hide_geoset_group(geosets, group);
};

/**
 * Load a model with parts of a character, which share its skeleton.
 * @param {GLContext} gl_context
 * @param {number} file_data_id
 * @param {Array} bones - bones of the character model
 * @returns {Promise<M2RendererGL|null>} null if it could not be loaded
 */
const load_part = async (gl_context, file_data_id, bones) => {
	try {
		const renderer = new M2RendererGL(await core.view.casc.getFile(file_data_id), gl_context, false, false);
		await renderer.load();

		if (bones)
			renderer.buildBoneRemapTable(bones);

		log.write('Loaded model %d with parts of a character', file_data_id);
		return renderer;
	} catch (e) {
		recorder.warn('Failed to load model %d with parts of the character: %s', file_data_id, e.message);
		return null;
	}
};

/**
 * Only show the geosets of a model with parts which have been chosen.
 * @param {M2RendererGL} renderer
 * @param {Set<number>} geosets
 */
const apply_part_geosets = (renderer, geosets) => {
	const sub_meshes = renderer.m2?.skins?.[0]?.subMeshes;
	if (!sub_meshes || !renderer.draw_calls)
		return;

	for (let i = 0; i < renderer.draw_calls.length && i < sub_meshes.length; i++)
		renderer.draw_calls[i].visible = sub_meshes[i].submeshID === 0 || geosets.has(sub_meshes[i].submeshID);
};

/**
 * Load the shape of the face that has been chosen. Not all faces have one.
 * @param {M2RendererGL} renderer
 * @param {number} file_data_id - Model of the character
 * @param {Array<{ choiceID: number }>} choices
 * @returns {Promise<FaceShape|null>}
 */
const load_face_shape = async (renderer, file_data_id, choices) => {
	const bone_file_data_id = choices
		.map(({ choiceID }) => DBCharacterCustomization.get_choice_bone_file_data_id(choiceID, file_data_id))
		.find(id => id !== undefined);

	if (bone_file_data_id === undefined)
		return null;

	if (renderer.shape?.file_data_id === bone_file_data_id)
		return renderer.shape;

	// three faces of female nightborne have the file of a male one, which would bend their fingers
	const { m2, skelLoader, childSkelLoader, bones } = renderer;
	if (!bones || ![m2, skelLoader, childSkelLoader].some(source => source?.boneFileIDs?.includes(bone_file_data_id))) {
		log.write('The shape %d of a face is not for model %d', bone_file_data_id, file_data_id);
		return null;
	}

	try {
		const file = new BONELoader(await core.view.casc.getFile(bone_file_data_id));
		await file.load();
		return new FaceShape(bone_file_data_id, bones, file);
	} catch (e) {
		recorder.warn('Failed to load the shape %d of a face: %s', bone_file_data_id, e.message);
		return null;
	}
};

/**
 * Give a character the shape of its face, along with everything that shares its skeleton, such
 * as horns. This has to be done again after loading more of them.
 * @param {{ renderer: M2RendererGL, collection_renderers: Map, part_renderers: Map }} character
 * @param {number} file_data_id - Model of the character
 * @param {Array<{ choiceID: number }>} choices
 */
const update_face_shape = async ({ renderer, collection_renderers, part_renderers }, file_data_id, choices) => {
	const shape = await load_face_shape(renderer, file_data_id, choices);
	const worn = [...collection_renderers.values()].flatMap(({ renderers }) => renderers);

	for (const model of [renderer, ...worn, ...[...part_renderers.values()].map(({ renderer }) => renderer)])
		model.setShape(shape);
};

/**
 * Get where parts have their textures from. Skin is the same as that of the character, and all
 * others are files.
 * @param {Array<{ optionID: number, choiceID: number }>} choices
 * @param {number} layout_id
 * @param {Map<number, CharMaterialRenderer>} chr_materials
 * @returns {{ skin: Map<number, number>, files: Map<number, number> }} by texture type, with the type
 * of the material for skin and the file data id for others
 */
const get_part_textures = (choices, layout_id, chr_materials) => {
	const { SKIN_TEXTURE_TYPE, SKIN_EXTRA_TEXTURE_TYPE } = character_appearance;
	const skin = new Map();

	// metal parts of mechagnomes have a skin of their own, but other models do not
	for (const type of [SKIN_TEXTURE_TYPE, SKIN_EXTRA_TEXTURE_TYPE]) {
		const material_type = [type, SKIN_TEXTURE_TYPE].find(type => chr_materials.has(type));
		if (material_type !== undefined)
			skin.set(type, material_type);
	}

	return { skin, files: character_appearance.resolve_replaceable_textures(choices, layout_id) };
};

/**
 * Show the textures of parts of a character.
 * @param {M2RendererGL} renderer
 * @param {{ skin: Map<number, number>, files: Map<number, number> }} textures - from get_part_textures()
 * @param {Map<number, CharMaterialRenderer>} chr_materials
 */
const apply_part_textures = async (renderer, { skin, files }, chr_materials) => {
	for (const type of new Set(renderer.m2?.textureTypes ?? [])) {
		// these are part of the model, and have been loaded along with it
		if (type === 0)
			continue;

		if (skin.has(type)) {
			const chr_material = chr_materials.get(skin.get(type));
			await renderer.overrideTextureTypeWithPixels(type, chr_material.glCanvas.width, chr_material.glCanvas.height, chr_material.getRawPixels());
		} else if (files.has(type)) {
			await renderer.overrideTextureType(type, files.get(type));
		}
	}
};

/**
 * Put together the textures of a character, such as its skin along with the armor that is drawn on it.
 * @param {CharacterLook} look
 * @param {function(Map<number, CharMaterialRenderer>): Promise} callback - Called with materials by
 * texture type, which are disposed of afterwards
 */
const with_materials = async ({ wearer, equipment, customization_choices, layout_id, baked_texture = null, guild_tabard }, callback) => {
	const materials = new Map();

	try {
		await character_appearance.apply_customization_textures(null, customization_choices, layout_id, materials, baked_texture);

		if (equipment)
			await apply_equipment_textures(equipment, wearer, layout_id, materials, guild_tabard);

		for (const chr_material of materials.values())
			await chr_material.update();

		await callback(materials);
	} finally {
		character_appearance.dispose_materials(materials);
	}
};

const dispose_models = ({ renderer, equipment_renderers, collection_renderers, part_renderers }) => {
	renderer?.dispose();

	for (const entry of equipment_renderers.values()) {
		for (const { renderer } of entry.renderers)
			renderer.dispose();
	}

	for (const entry of collection_renderers.values()) {
		for (const renderer of entry.renderers)
			renderer.dispose();
	}

	for (const { renderer } of part_renderers.values())
		renderer.dispose();
};

/**
 * Load the models of a character that is not being previewed, with the same geosets that a
 * preview would have.
 * @param {GLContext} gl_context
 * @param {CharacterLook} look
 */
const load_models = async (gl_context, { file_data_id, wearer, customization_choices, equipment, custom_geosets: changed_geosets = [] }) => {
	const character = { renderer: null, geosets: [], equipment_renderers: new Map(), collection_renderers: new Map(), part_renderers: new Map() };

	try {
		character.renderer = new M2RendererGL(await core.view.casc.getFile(file_data_id), gl_context, false, false);
		await character.renderer.load();

		const { bones } = character.renderer;
		const skin = await character.renderer.m2.getSkin(0);
		character.geosets = skin.subMeshes.map(mesh => ({ id: mesh.submeshID, checked: true }));
		character_appearance.apply_customization_geosets(character.geosets, customization_choices);
		hide_replaced_geosets(character.geosets, customization_choices);

		for (const [part_file_data_id, geosets] of get_parts(customization_choices)) {
			const renderer = await load_part(gl_context, part_file_data_id, bones);
			if (renderer === null)
				continue;

			apply_part_geosets(renderer, geosets);
			character.part_renderers.set(part_file_data_id, { renderer });
		}

		if (equipment) {
			apply_equipment_geosets(character.geosets, equipment, wearer);

			for (const [slot_id, entry] of equipment) {
				const { attachments, collections } = await load_equipment_models(gl_context, slot_id, entry, wearer, bones);
				character.equipment_renderers.set(slot_id, { renderers: attachments, display_id: entry.display_id });
				character.collection_renderers.set(slot_id, { renderers: collections, display_id: entry.display_id });
			}
		}

		custom_geosets.apply_changes(character.geosets, changed_geosets);
		await update_face_shape(character, file_data_id, customization_choices);
	} catch (e) {
		dispose_models(character);
		throw e;
	}

	return character;
};

/**
 * Load a character so that it can be drawn, but without showing it in a tab.
 * @param {GLContext} gl_context
 * @param {CharacterLook} look
 * @returns {Promise<{ renderer: M2RendererGL, equipment_renderers: Map, collection_renderers: Map, part_renderers: Map, dispose: function }>}
 */
const load_character = async (gl_context, look) => {
	const character = await load_models(gl_context, look);
	const dispose = () => dispose_models(character);
	const { renderer, part_renderers } = character;

	try {
		for (const [index, { checked }] of character.geosets.entries())
			renderer.draw_calls[index].visible = checked;

		const cloak_texture = get_cloak_texture(look.equipment);
		if (cloak_texture)
			await renderer.overrideTextureType(DBItemDisplayInfoModelMatRes.CLOAK_TEXTURE_TYPE, cloak_texture);

		await with_materials(look, async materials => {
			await character_appearance.upload_textures_to_gpu(renderer, materials);

			const textures = get_part_textures(look.customization_choices, look.layout_id, materials);
			for (const part of part_renderers.values())
				await apply_part_textures(part.renderer, textures, materials);
		});
	} catch (e) {
		dispose();
		throw e;
	}

	return { ...character, dispose };
};

/**
 * Add everything to an export that the model of a character does not have. This is the shape of
 * its face, and what has a model of its own, which are equipment and parts.
 * @param {M2Exporter} exporter
 * @param {string} format
 * @param {{ renderer: M2RendererGL, equipment_renderers: Map, collection_renderers: Map, part_renderers?: Map }} character
 * @param {Map<number, EquipmentEntry>|null} equipment
 * @param {boolean} apply_pose - whether the character is exported in its current pose
 * @param {{ skin: Map<number, number>, files: Map<number, number> }} [part_textures] - from get_part_textures()
 */
const add_worn_models_to_export = (exporter, format, character, equipment, apply_pose, part_textures) => {
	const { renderer, equipment_renderers, collection_renderers, part_renderers } = character;
	if (renderer.shape !== null)
		exporter.setShapedGeometry(renderer.m2.vertices, renderer.m2.normals);

	const char_exporter = new CharacterExporter(renderer, equipment_renderers, collection_renderers, part_renderers);
	const is_rigged = format !== 'OBJ' && format !== 'STL';

	const models = char_exporter.get_equipment_geometry(apply_pose).map(geom => ({
		...geom,
		item_id: equipment?.get(geom.slot_id)?.item_id,
		display_id: equipment?.get(geom.slot_id)?.display_id,
		textures: geom.renderer.replaceable_textures ?? [],
		part_textures: geom.is_part ? part_textures : undefined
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
 * Create an exporter for a character which is not being previewed.
 * @param {object} options
 * @param {GLContext} options.gl_context
 * @param {BufferWrapper} options.data - Contents of its model
 * @param {CharacterLook} options.look
 * @param {string} options.format
 * @param {number} [options.scale]
 * @returns {Promise<{ exporter: M2Exporter, dispose: function }>} dispose has to be called after exporting
 */
const create_exporter = async ({ gl_context, data, look, format, scale = 1 }) => {
	const { equipment, customization_choices, layout_id } = look;
	const exporter = new M2Exporter(data, [get_cloak_texture(equipment)], look.file_data_id);
	exporter.setScale(scale);

	let part_textures;
	await with_materials(look, async materials => {
		for (const [texture_type, chr_material] of materials)
			exporter.addURITexture(texture_type, chr_material.getURI());

		part_textures = get_part_textures(customization_choices, layout_id, materials);
	});

	const character = await load_models(gl_context, look);
	const dispose = () => dispose_models(character);

	try {
		exporter.setGeosetMask(character.geosets);
		add_worn_models_to_export(exporter, format, character, equipment, false, part_textures);
	} catch (e) {
		dispose();
		throw e;
	}

	return { exporter, dispose };
};

/**
 * Export a character.
 * @param {M2Exporter} exporter
 * @param {string} out - path with the extension of the format
 * @param {string} format
 * @param {ExportHelper} helper
 * @param {Array} file_manifest
 * @param {BlendExporter|null} blend
 * @returns {Promise<string[]>} models which were exported, there are several if geosets are split
 */
const export_character = async (exporter, out, format, helper, file_manifest, blend) => {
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

module.exports = {
	DEFAULT_GUILD_TABARD,
	get_item_equipment,
	get_cloak_texture,
	apply_equipment_geosets,
	apply_equipment_textures,
	load_equipment_models,
	get_customized_model,
	get_parts,
	hide_replaced_geosets,
	load_part,
	apply_part_geosets,
	get_part_textures,
	apply_part_textures,
	update_face_shape,
	load_character,
	add_worn_models_to_export,
	create_exporter,
	export_character
};
