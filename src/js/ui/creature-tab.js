/*!
	Part of wow.export (https://github.com/Kruithne/wow.export), License: MIT
	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */

// Tabs with a list of creatures, a preview of them, and options for exporting them. What is
// in the list depends on the tab, but each entry needs what DBCreatureList has for a creature.
const core = require('../core');
const log = require('../log');
const util = require('util');
const ExportHelper = require('../casc/export-helper');
const BlendExporter = require('../3D/exporters/BlendExporter');
const listfile = require('../casc/listfile');
const EncryptionError = require('../casc/blte-reader').EncryptionError;
const InstallType = require('../install-type');
const listboxContext = require('./listbox-context');

const BLPFile = require('../casc/blp');
const M2RendererGL = require('../3D/renderers/M2RendererGL');
const M2Exporter = require('../3D/exporters/M2Exporter');

const DBCreatures = require('../db/caches/DBCreatures');
const DBCharacterCustomization = require('../db/caches/DBCharacterCustomization');
const DBCreatureDisplayExtra = require('../db/caches/DBCreatureDisplayExtra');
const DBItemDisplayInfoModelMatRes = require('../db/caches/DBItemDisplayInfoModelMatRes');
const { get_slot_name } = require('../wow/EquipmentSlots');

const textureRibbon = require('./texture-ribbon');
const textureExporter = require('./texture-exporter');
const modelViewerUtils = require('./model-viewer-utils');
const character_appearance = require('./character-appearance');
const character_model = require('./character-model');
const creature_model = require('./creature-model');

// what a list shows for an entry: its name, and an ID such as 1423 or display:3167.
const ENTRY_PATTERN = /^(.+)\s+\[([\w:]+)\]$/;

/**
 * Get what a list shows for its entries, which ends with their ID.
 * @param {Iterable<{ id: number|string, name: string }>} entries
 * @returns {string[]} sorted by name
 */
const get_list = (entries) => {
	return [...entries]
		.map(({ id, name }) => ({ text: name + ' [' + id + ']', key: name.toLowerCase() }))
		.sort((a, b) => a.key.localeCompare(b.key))
		.map(({ text }) => text);
};

/**
 * Create a tab.
 * @param {object} options
 * @param {string} options.label - Text of the button that opens it
 * @param {string} options.icon
 * @param {string} options.prefix - What the names for its viewer in core.view start with, such as creature for creatureViewerAnims
 * @param {string} options.list - What the names for its list end with there, such as Creatures for selectionCreatures
 * @param {string} options.element - What the IDs of its elements start with, such as creature for creature-sidebar
 * @param {function(): string} options.get_unit - Gets what to call an entry
 * @param {function(): Promise} options.load - Loads the entries, and shows them using get_list()
 * @param {number} [options.load_steps] - How often this reports what it is loading
 * @param {function(string): object|undefined} options.find_entry - Finds the entry with an ID from the list
 * @param {function(object): string} options.get_file - Gets where an entry is exported to, without extension
 * @param {function(object)} [options.on_preview] - Called with each entry that is previewed
 * @param {function(function(object): Promise)} [options.mounted] - Called with the function to preview an entry
 * @param {string} [options.sidebar] - Template for the top of the sidebar
 * @param {string} [options.overlay] - Template to show on top of the preview
 * @param {object} [options.methods] - Used by these templates
 * @returns {object} The module
 */
const create_creature_tab = (options) => {
	const { prefix, list, element, get_unit, get_file } = options;
	const state = modelViewerUtils.create_view_state(core, prefix);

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
	let creature_wearer = null;

	// customizations which are not part of the model of the race, by file data id
	const part_renderers = new Map();
	let creature_layout_id = 0;
	let equipment_refresh_lock = false;

	const get_creature_displays = (file_data_id) => {
		return DBCreatures.getCreatureDisplaysByFileDataID(file_data_id) ?? [];
	};

	const get_entry = (text) => {
		const match = text.match(ENTRY_PATTERN);
		return match ? options.find_entry(match[2]) : undefined;
	};

	// entries of different kinds can have the same ID.
	const is_active_creature = (creature) => {
		return active_creature !== undefined && active_creature.kind === creature.kind && active_creature.id === creature.id;
	};

	// the preview can show another look than the entry of the list, which stays when selecting more.
	const get_chosen_look = (creature) => is_active_creature(creature) ? active_creature : creature;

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
	 * Apply equipment geosets to creature character model.
	 */
	const apply_creature_equipment_geosets = () => {
		if (!active_renderer || !is_character_model)
			return;

		const geosets = state.geosets;
		if (!geosets || geosets.length === 0)
			return;

		const enabled = get_enabled_equipment();
		if (!enabled)
			return;

		character_model.apply_equipment_geosets(geosets, enabled, creature_wearer);
		active_renderer.updateGeosets();
	};

	/**
	 * Apply equipment textures to creature character model.
	 */
	const apply_creature_equipment_textures = async () => {
		if (!active_renderer || !is_character_model)
			return;

		const enabled = get_enabled_equipment();
		if (!enabled)
			return;

		// cloaks have their own texture rather than being part of the skin
		const cloak_texture = character_model.get_cloak_texture(enabled);
		if (cloak_texture)
			await active_renderer.overrideTextureType(DBItemDisplayInfoModelMatRes.CLOAK_TEXTURE_TYPE, cloak_texture);

		if (creature_layout_id !== 0)
			await character_model.apply_equipment_textures(enabled, creature_wearer, creature_layout_id, creature_chr_materials);
	};

	/**
	 * Apply equipment 3D models (weapons, shoulders, helmets, capes, etc.).
	 */
	const apply_creature_equipment_models = async () => {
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

			const { attachments, collections } = await character_model.load_equipment_models(state.context?.gl_context, slot_id, entry, creature_wearer, active_renderer.bones);

			if (attachments.length > 0)
				equipment_model_renderers.set(slot_id, { renderers: attachments, display_id: entry.display_id });

			if (collections.length > 0)
				collection_model_renderers.set(slot_id, { renderers: collections, display_id: entry.display_id });
		}
	};

	/**
	 * Load customizations which have a model of their own, such as horns of demon hunters.
	 */
	const load_creature_parts = async (customization_choices) => {
		for (const [file_data_id, geosets] of character_model.get_parts(customization_choices)) {
			const renderer = await character_model.load_part(state.context?.gl_context, file_data_id, active_renderer.bones);
			if (renderer === null)
				continue;

			character_model.apply_part_geosets(renderer, geosets);
			part_renderers.set(file_data_id, { renderer });
		}
	};

	const get_worn_models = () => ({
		renderer: active_renderer,
		equipment_renderers: equipment_model_renderers,
		collection_renderers: collection_model_renderers,
		part_renderers
	});

	/**
	 * Upload the textures of a creature to the GPU, which it shares with its parts.
	 */
	const upload_creature_textures = async (customization_choices) => {
		await character_appearance.upload_textures_to_gpu(active_renderer, creature_chr_materials);

		const part_textures = character_model.get_part_textures(customization_choices, creature_layout_id, creature_chr_materials);
		for (const { renderer } of part_renderers.values())
			await character_model.apply_part_textures(renderer, part_textures, creature_chr_materials);
	};

	/**
	 * Dispose of all models which belong to a creature, but are not part of its own.
	 */
	const dispose_creature_models = () => {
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

		for (const { renderer } of part_renderers.values())
			renderer.dispose();
		part_renderers.clear();

		creature_equipment = null;
		creature_extra_info = null;
		creature_wearer = null;
		creature_layout_id = 0;
	};

	/**
	 * Full equipment refresh: geosets, textures, models.
	 */
	const refresh_creature_equipment = async () => {
		if (!active_renderer || !is_character_model || !creature_equipment)
			return;

		// re-apply customization geosets first (reset)
		const display_info = DBCreatures.getDisplayInfo(active_creature.displayID);
		const customization_choices = creature_model.get_npc_choices(display_info.extendedDisplayInfoID, creature_layout_id);
		character_appearance.apply_customization_geosets(state.geosets, customization_choices);
		character_model.hide_replaced_geosets(state.geosets, customization_choices);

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
		apply_creature_equipment_geosets();
		await apply_creature_equipment_textures();
		await upload_creature_textures(customization_choices);
		await apply_creature_equipment_models();
		await character_model.update_face_shape(get_worn_models(), active_file_data_id, customization_choices);
	};

	const preview_creature = async (creature) => {
		using _lock = core.create_busy_lock();
		core.setToast('progress', util.format('Loading %s, please wait...', creature.name), null, -1, false);
		log.write('Previewing %s %s (ID: %s)', get_unit(), creature.name, creature.id);

		textureRibbon.reset();
		modelViewerUtils.clear_texture_preview(state);

		state.skins = [];
		state.skinsSelection = [];
		state.anims = [];
		state.animSelection = null;

		options.on_preview?.(creature);

		try {
			if (active_renderer) {
				active_renderer.dispose();
				active_renderer = null;
				active_file_data_id = null;
				active_creature = undefined;
			}

			character_appearance.dispose_materials(creature_chr_materials);
			dispose_creature_models();
			active_skins.clear();
			selected_variant_texture_ids.length = 0;
			is_character_model = false;
			state.equipment = [];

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
				const gl_context = state.context?.gl_context;

				state.activeType = 'm2';

				active_renderer = new M2RendererGL(file, gl_context, true, true);
				active_renderer.geosetKey = prefix + 'ViewerGeosets';
				await active_renderer.load();

				// apply customization geosets
				const layout_id = DBCharacterCustomization.get_texture_layout_id(chr_model_id);
				const geosets = state.geosets;
				const customization_choices = creature_model.get_npc_choices(display_info.extendedDisplayInfoID, layout_id);
				character_appearance.apply_customization_geosets(geosets, customization_choices);
				character_model.hide_replaced_geosets(geosets, customization_choices);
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
				creature_wearer = creature_model.get_npc_wearer(extra);
				creature_layout_id = layout_id;
				creature_equipment = creature_model.build_creature_equipment(display_info.extendedDisplayInfoID, creature);

				if (creature_equipment) {
					const checklist = build_equipment_checklist(creature_equipment);
					creature_equipment._checklist = checklist;
					state.equipment = checklist;

					apply_creature_equipment_geosets();
					await apply_creature_equipment_textures();
				}

				await load_creature_parts(customization_choices);
				await upload_creature_textures(customization_choices);

				if (creature_equipment)
					await apply_creature_equipment_models();

				await character_model.update_face_shape(get_worn_models(), file_data_id, customization_choices);

				state.anims = modelViewerUtils.extract_animations(active_renderer);
				state.animSelection = 'none';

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
				const gl_context = state.context?.gl_context;

				const model_type = modelViewerUtils.detect_model_type(file);
				const file_name = listfile.getByID(file_data_id) ?? listfile.formatUnknownFile(file_data_id, modelViewerUtils.get_model_extension(model_type));

				if (model_type === modelViewerUtils.MODEL_TYPE_M2)
					state.activeType = 'm2';
				else if (model_type === modelViewerUtils.MODEL_TYPE_WMO)
					state.activeType = 'wmo';
				else
					state.activeType = 'm3';

				active_renderer = modelViewerUtils.create_renderer(file, model_type, gl_context, core.view.config.modelViewerShowTextures, file_name);

				if (model_type === modelViewerUtils.MODEL_TYPE_M2)
					active_renderer.geosetKey = prefix + 'ViewerGeosets';
				else if (model_type === modelViewerUtils.MODEL_TYPE_WMO) {
					active_renderer.wmoGroupKey = prefix + 'ViewerWMOGroups';
					active_renderer.wmoSetKey = prefix + 'ViewerWMOSets';
				}

				await active_renderer.load();

				if (model_type === modelViewerUtils.MODEL_TYPE_M2) {
					const skin_list = [];
					for (const { id, label, display } of modelViewerUtils.get_skins(file_data_id, get_creature_displays(file_data_id), creature.displayID)) {
						skin_list.push({ id, label });
						active_skins.set(id, display);
					}

					state.skins = skin_list;

					const matching_skin = skin_list.find(skin => active_skins.get(skin.id)?.ID === creature.displayID);
					state.skinsSelection = matching_skin ? [matching_skin] : skin_list.slice(0, 1);

					state.anims = modelViewerUtils.extract_animations(active_renderer);
					state.animSelection = 'none';
				}

				active_file_data_id = file_data_id;
				active_creature = creature;
			}

			const has_content = active_renderer.draw_calls?.length > 0 || active_renderer.groups?.length > 0;

			if (!has_content) {
				core.setToast('info', util.format('The model %s doesn\'t have any 3D data associated with it.', creature.name), null, 4000);
			} else {
				core.hideToast();

				if (state.autoAdjust)
					requestAnimationFrame(() => state.context?.fitCamera?.());
			}
		} catch (e) {
			if (e instanceof EncryptionError) {
				core.setToast('error', util.format('The model %s is encrypted with an unknown key (%s).', creature.name, e.key), null, -1);
				log.write('Failed to decrypt model %s (%s)', creature.name, e.key);
			} else {
				core.setToast('error', 'Unable to preview ' + get_unit() + ' ' + creature.name, { 'View Log': () => log.openRuntimeLog() }, -1);
				log.write('Failed to open CASC file: %s', e.message);
			}
		} finally {
			equipment_refresh_lock = false;
		}
	};

	const export_files = async (entries) => {
		const export_paths = core.openLastExportStream();
		const format = core.view.config.exportCreatureFormat;

		if (format === 'PNG' || format === 'CLIPBOARD') {
			if (active_file_data_id) {
				const canvas = document.getElementById(element + '-preview').querySelector('canvas');
				await modelViewerUtils.export_preview(core, format, canvas, get_file(active_creature) + '.png');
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
		const helper = new ExportHelper(entries.length, get_unit());
		helper.start();

		for (const entry of entries) {
			if (helper.isCancelled())
				break;

			const creature = get_chosen_look(entry);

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

					const { file_data_id } = creature_model.get_npc_model(extra);
					if (!file_data_id) {
						helper.mark(creature_name, false, 'No character model found');
						continue;
					}

					const data = await casc.getFile(file_data_id);
					const file_name = listfile.getByID(file_data_id) ?? listfile.formatUnknownFile(file_data_id, '.m2');
					const export_path = ExportHelper.getExportPath(get_file(creature) + '.m2');

					// creatures can share a model, but not their appearance
					const is_active = is_character_model && is_active_creature(creature);

					if (format === 'RAW') {
						const exporter = new M2Exporter(data, [], file_data_id);
						await export_paths?.writeLine(export_path);
						await exporter.exportRaw(export_path, helper, file_manifest);
						helper.mark(creature_name, true);
					} else {
						const ext = modelViewerUtils.EXPORT_EXTENSIONS[format] ?? '.gltf';
						const final_path = ExportHelper.replaceExtension(export_path, ext);
						const mark_file_name = ExportHelper.getRelativeExport(final_path);

						let exporter;
						let dispose = null;

						if (is_active) {
							const equipment = get_enabled_equipment();
							const customization_choices = creature_model.get_npc_choices(display_info.extendedDisplayInfoID, creature_layout_id);
							exporter = new M2Exporter(data, [character_model.get_cloak_texture(equipment)], file_data_id);
							exporter.setScale(creature_model.get_export_scale(creature.displayID));

							for (const [texture_type, chr_material] of creature_chr_materials)
								exporter.addURITexture(texture_type, chr_material.getURI());

							exporter.setGeosetMask(state.geosets);

							let apply_pose = false;
							if (active_renderer && core.view.config.modelsExportApplyPose && (format === 'OBJ' || format === 'STL')) {
								const baked = active_renderer.getBakedGeometry();
								if (baked)
									exporter.setPosedGeometry(baked.vertices, baked.normals);

								// geometry is only posed while an animation is selected
								apply_pose = active_renderer.current_animation !== null;
							}

							character_model.add_worn_models_to_export(exporter, format, get_worn_models(), equipment, apply_pose, character_model.get_part_textures(customization_choices, creature_layout_id, creature_chr_materials));
						} else {
							const gl_context = state.context.gl_context;
							({ exporter, dispose } = await creature_model.create_npc_exporter({ gl_context, data, creature, format }));
						}

						let files;
						try {
							files = await character_model.export_character(exporter, final_path, format, helper, file_manifest, blend);
						} finally {
							dispose?.();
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
				const export_path = ExportHelper.getExportPath(get_file(creature) + file_ext);

				const is_active = file_data_id === active_file_data_id;
				const is_m2 = model_type === modelViewerUtils.MODEL_TYPE_M2;

				const skins = is_m2
					? modelViewerUtils.get_batch_skins(core, format, file_data_id, get_creature_displays(file_data_id), creature.displayID)
					: null;

				// other creatures with the same model start with their own skin, not that of the preview.
				const is_previewed = is_active && is_active_creature(creature);
				const selected_skin = is_previewed
					? state.skinsSelection[0]?.id
					: skins?.find(skin => skin.display.ID === creature.displayID)?.id;

				// skins are displays of their own, which can also have a different size.
				const shown_display = is_previewed ? active_skins.get(selected_skin)?.ID : undefined;

				let variant_textures = [];
				let geoset_mask = null;

				if (is_previewed) {
					variant_textures = selected_variant_texture_ids;
					geoset_mask = state.geosets;
				} else if (is_m2 && skins === null) {
					({ textures: variant_textures, geosets: geoset_mask } = await creature_model.get_creature_appearance(creature, data, file_data_id));
				}

				const mark_name = await modelViewerUtils.export_model({
					core,
					data,
					file_data_id,
					file_name,
					format,
					export_path,
					helper,
					file_manifest,
					variant_textures,
					geoset_mask,
					skins,
					selected_skin,
					scale: creature_model.get_export_scale(shown_display ?? creature.displayID),
					wmo_group_mask: is_active ? state.wmoGroups : null,
					wmo_set_mask: is_active ? state.wmoSets : null,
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

	return {
		register() {
			this.registerNavButton(options.label, options.icon, InstallType.CASC);
		},

		template: `
			<div class="tab list-tab" id="tab-${element}s">
				<div class="list-container">
					<component :is="$components.Listbox" v-model:selection="$core.view.selection${list}" v-model:filter="$core.view.userInputFilter${list}" :items="$core.view.listfile${list}" :keyinput="true" :regex="$core.view.config.regexFilters" :copymode="$core.view.config.copyMode" :pasteselection="$core.view.config.pasteSelection" :copytrimwhitespace="$core.view.config.removePathSpacesCopy" :includefilecount="true" :unittype="get_unit()" persistscrollkey="${element}s" @contextmenu="handle_listbox_context"></component>
					<component :is="$components.ContextMenu" :node="$core.view.contextMenus.nodeListbox" v-slot:default="context" @close="$core.view.contextMenus.nodeListbox = null">
						<span @click.self="copy_creature_names(context.node.selection)">Copy name{{ context.node.count > 1 ? 's' : '' }}</span>
						<span @click.self="copy_creature_ids(context.node.selection)">Copy ID{{ context.node.count > 1 ? 's' : '' }}</span>
					</component>
				</div>
				<div class="filter">
					<div class="regex-info" v-if="$core.view.config.regexFilters" :title="$core.view.regexTooltip">Regex Enabled</div>
					<input type="text" v-model="$core.view.userInputFilter${list}" :placeholder="'Filter ' + get_unit() + 's...'"/>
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
					<div id="${element}-texture-preview" v-if="$core.view.${prefix}TexturePreviewURL.length > 0" class="preview-background">
						<div id="${element}-texture-preview-toast" @click="$core.view.${prefix}TexturePreviewURL = ''">Close Preview</div>
						<div class="image" :style="{ 'max-width': $core.view.${prefix}TexturePreviewWidth + 'px', 'max-height': $core.view.${prefix}TexturePreviewHeight + 'px' }">
							<div class="image" :style="{ 'background-image': 'url(' + $core.view.${prefix}TexturePreviewURL + ')' }"></div>
							<div class="uv-overlay" v-if="$core.view.${prefix}TexturePreviewUVOverlay" :style="{ 'background-image': 'url(' + $core.view.${prefix}TexturePreviewUVOverlay + ')' }"></div>
						</div>
						<div id="uv-layer-buttons" v-if="$core.view.${prefix}ViewerUVLayers.length > 0">
							<button
								v-for="layer in $core.view.${prefix}ViewerUVLayers"
								:key="layer.name"
								:class="{ active: layer.active }"
								@click="toggle_uv_layer(layer.name)"
								class="uv-layer-button"
							>
								{{ layer.name }}
							</button>
						</div>
					</div>
					<div class="preview-background" id="${element}-preview">
						${options.overlay ?? ''}
						<input v-if="$core.view.config.modelViewerShowBackground" type="color" id="background-color-input" v-model="$core.view.config.modelViewerBackgroundColor" title="Click to change background color"/>
						<component :is="$components.ModelViewerGL" v-if="$core.view.${prefix}ViewerContext" :context="$core.view.${prefix}ViewerContext"></component>
						<div v-if="$core.view.${prefix}ViewerAnims && $core.view.${prefix}ViewerAnims.length > 0 && !$core.view.${prefix}TexturePreviewURL" class="preview-dropdown-overlay">
							<select v-model="$core.view.${prefix}ViewerAnimSelection">
								<option v-for="animation in $core.view.${prefix}ViewerAnims" :key="animation.id" :value="animation.id">
									{{ animation.label }}
								</option>
							</select>
							<div v-if="$core.view.${prefix}ViewerAnimSelection !== 'none'" class="anim-controls">
								<button class="anim-btn anim-step-left" :class="{ disabled: !$core.view.${prefix}ViewerAnimPaused }" @click="step_animation(-1)" title="Previous frame"></button>
								<button class="anim-btn" :class="$core.view.${prefix}ViewerAnimPaused ? 'anim-play' : 'anim-pause'" @click="toggle_animation_pause()" :title="$core.view.${prefix}ViewerAnimPaused ? 'Play' : 'Pause'"></button>
								<button class="anim-btn anim-step-right" :class="{ disabled: !$core.view.${prefix}ViewerAnimPaused }" @click="step_animation(1)" title="Next frame"></button>
								<div class="anim-scrubber" @mousedown="start_scrub" @mouseup="end_scrub">
									<input type="range" min="0" :max="$core.view.${prefix}ViewerAnimFrameCount - 1" :value="$core.view.${prefix}ViewerAnimFrame" @input="seek_animation($event.target.value)" />
									<div class="anim-frame-display">{{ $core.view.${prefix}ViewerAnimFrame }}</div>
								</div>
							</div>
						</div>
					</div>
				</div>
				<div class="preview-controls">
					<component :is="$components.MenuButton" :options="$core.view.menuButtonCreatures" :default="$core.view.config.exportCreatureFormat" @change="$core.view.config.exportCreatureFormat = $event" class="upward" :disabled="$core.view.isBusy" @click="export_selection"></component>
				</div>
				<div id="${element}-sidebar" class="sidebar">
					${options.sidebar ?? ''}
					<span class="header">Preview</span>
					<label class="ui-checkbox" :title="'Automatically preview a ' + get_unit() + ' when selecting it'">
						<input type="checkbox" v-model="$core.view.config.creatureAutoPreview"/>
						<span>Auto Preview</span>
					</label>
					<label class="ui-checkbox" :title="'Automatically adjust camera when selecting a new ' + get_unit()">
						<input type="checkbox" v-model="$core.view.${prefix}ViewerAutoAdjust"/>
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
					<label v-if="['GLTF', 'GLB', 'BLEND'].includes($core.view.config.exportCreatureFormat) && $core.view.${prefix}ViewerActiveType === 'm2'" class="ui-checkbox" title="Include animations in export">
						<input type="checkbox" v-model="$core.view.config.modelsExportAnimations"/>
						<span>Export animations</span>
					</label>
					<label v-if="['GLTF', 'GLB', 'BLEND'].includes($core.view.config.exportCreatureFormat) && $core.view.${prefix}ViewerActiveType === 'm2'" class="ui-checkbox" title="Include points where weapons, armor and effects are attached">
						<input type="checkbox" v-model="$core.view.config.modelsExportAttachments"/>
						<span>Export attachment points</span>
					</label>
					<label v-if="['GLTF', 'GLB', 'BLEND'].includes($core.view.config.exportCreatureFormat) && $core.view.${prefix}ViewerActiveType === 'm2'" class="ui-checkbox" title="Include the cameras which the game uses for portraits of the model">
						<input type="checkbox" v-model="$core.view.config.modelsExportCameras"/>
						<span>Export cameras</span>
					</label>
					<label v-if="['GLTF', 'GLB', 'BLEND'].includes($core.view.config.exportCreatureFormat) && $core.view.${prefix}ViewerActiveType === 'm2'" class="ui-checkbox" title="Include points with the settings of particle effects, for recreating them in Blender">
						<input type="checkbox" v-model="$core.view.config.modelsExportParticles"/>
						<span>Export particle emitters</span>
					</label>
					<label v-if="['GLTF', 'GLB', 'BLEND'].includes($core.view.config.exportCreatureFormat) && $core.view.${prefix}ViewerActiveType === 'm2'" class="ui-checkbox" title="Export creatures with their size in the game, rather than that of the model">
						<input type="checkbox" v-model="$core.view.config.modelsExportCreatureScale"/>
						<span>Export creature size</span>
					</label>
					<label v-if="$core.view.config.exportCreatureFormat === 'BLEND' && $core.view.config.modelsExportTextures && $core.view.${prefix}ViewerActiveType === 'm2'" class="ui-checkbox" title="Include every skin of the model and its geosets in one file, with a menu in Blender to choose between them">
						<input type="checkbox" v-model="$core.view.config.modelsExportBatchBlends"/>
						<span>Batch Blends</span>
					</label>
					<label v-if="($core.view.config.exportCreatureFormat === 'OBJ' || $core.view.config.exportCreatureFormat === 'STL') && $core.view.${prefix}ViewerActiveType === 'm2'" class="ui-checkbox" title="Apply current animation pose to exported geometry">
						<input type="checkbox" v-model="$core.view.config.modelsExportApplyPose"/>
						<span>Apply pose</span>
					</label>
					<label v-if="$core.view.config.exportCreatureFormat === 'OBJ' && $core.view.${prefix}ViewerActiveType === 'm2'" class="ui-checkbox" title="Export each geoset as a separate OBJ file">
						<input type="checkbox" v-model="$core.view.config.modelsExportSplitGeosets"/>
						<span>Split Geosets</span>
					</label>
					<template v-if="$core.view.${prefix}ViewerActiveType === 'm2'">
						<template v-if="$core.view.${prefix}ViewerEquipment.length > 0">
							<span class="header">Equipment</span>
							<component :is="$components.FilteredCheckboxlist" :items="$core.view.${prefix}ViewerEquipment"></component>
						</template>
						<template v-if="$core.view.${prefix}ViewerGeosets.length > 0">
							<span class="header">Geosets</span>
							<component :is="$components.FilteredCheckboxlist" :items="$core.view.${prefix}ViewerGeosets"></component>
						</template>
						<template v-if="$core.view.config.modelsExportTextures && $core.view.${prefix}ViewerSkins.length > 0">
							<span class="header">Skins</span>
							<component :is="$components.Listboxb" :items="$core.view.${prefix}ViewerSkins" v-model:selection="$core.view.${prefix}ViewerSkinsSelection" :single="true"></component>
						</template>
					</template>
					<template v-if="$core.view.${prefix}ViewerActiveType === 'wmo'">
						<span class="header">WMO Groups</span>
						<component :is="$components.FilteredCheckboxlist" :items="$core.view.${prefix}ViewerWMOGroups"></component>
						<span class="header">Doodad Sets</span>
						<component :is="$components.Checkboxlist" :items="$core.view.${prefix}ViewerWMOSets"></component>
					</template>
				</div>
			</div>
		`,

		methods: {
			...options.methods,
			get_unit,

			async initialize() {
				core.showLoadingScreen(creature_model.LOAD_STEPS + (options.load_steps ?? 0));
				await creature_model.load_data(text => core.progressLoadingScreen(text));
				await options.load();

				if (!state.context) {
					state.context = Object.seal({
						getActiveRenderer: () => active_renderer,
						getEquipmentRenderers: () => equipment_model_renderers,
						getCollectionRenderers: () => collection_model_renderers,
						getSkinnedRenderers: () => part_renderers,
						gl_context: null,
						fitCamera: null
					});
				}

				core.hideLoadingScreen();
			},

			handle_listbox_context(data) {
				listboxContext.handle_context_menu(data);
			},

			copy_creature_names(selection) {
				const names = selection.map(entry => {
					if (typeof entry === 'string') {
						const match = entry.match(ENTRY_PATTERN);
						return match ? match[1] : entry;
					}
					return entry.name || entry;
				});
				nw.Clipboard.get().set(names.join('\n'), 'text');
			},

			copy_creature_ids(selection) {
				const ids = selection.map(entry => {
					if (typeof entry === 'string') {
						const match = entry.match(ENTRY_PATTERN);
						return match ? match[2] : '';
					}
					return entry.id?.toString() || '';
				}).filter(id => id);
				nw.Clipboard.get().set(ids.join('\n'), 'text');
			},

			async preview_texture(slot) {
				// the skin of a character is composed of several textures, rather than being a file
				if (slot.fileDataID)
					await modelViewerUtils.preview_texture_by_id(core, state, active_renderer, slot.fileDataID, slot.displayName);
				else
					modelViewerUtils.preview_ribbon_image(state, active_renderer, slot);
			},

			async export_ribbon_texture(file_data_id, display_name) {
				await textureExporter.exportSingleTexture(file_data_id);
			},

			toggle_uv_layer(layer_name) {
				modelViewerUtils.toggle_uv_layer(state, active_renderer, layer_name);
			},

			async export_selection() {
				const user_selection = core.view['selection' + list];
				if (user_selection.length === 0) {
					core.setToast('info', 'You didn\'t select any ' + get_unit() + 's to export; you should do that first.');
					return;
				}

				await export_files(user_selection.map(get_entry).filter(entry => entry !== undefined));
			},

			toggle_animation_pause() {
				if (!active_renderer)
					return;

				const paused = !state.animPaused;
				state.animPaused = paused;
				active_renderer.set_animation_paused(paused);
			},

			step_animation(delta) {
				if (!state.animPaused || !active_renderer)
					return;

				active_renderer.step_animation_frame(delta);
				state.animFrame = active_renderer.get_animation_frame();
			},

			seek_animation(frame) {
				if (!active_renderer)
					return;

				active_renderer.set_animation_frame(parseInt(frame));
				state.animFrame = parseInt(frame);
			},

			start_scrub() {
				this._was_paused_before_scrub = state.animPaused;
				if (!this._was_paused_before_scrub) {
					state.animPaused = true;
					active_renderer?.set_animation_paused?.(true);
				}
			},

			end_scrub() {
				if (!this._was_paused_before_scrub) {
					state.animPaused = false;
					active_renderer?.set_animation_paused?.(false);
				}
			}
		},

		async mounted() {
			await this.initialize();

			core.view.$watch(prefix + 'ViewerSkinsSelection', async selection => {
				if (!active_renderer || active_skins.size === 0)
					return;

				const selected = selection[0];
				if (!selected)
					return;

				const display = active_skins.get(selected.id);

				modelViewerUtils.apply_skin_geosets(state.geosets, display);

				if (display.textures.length > 0)
					selected_variant_texture_ids = [...display.textures];

				active_renderer.applyReplaceableTextures(display);
			});

			core.view.$watch(prefix + 'ViewerAnimSelection', async selected_animation_id => {
				if (state.anims.length === 0)
					return;

				await modelViewerUtils.handle_animation_change(
					active_renderer,
					state,
					selected_animation_id
				);
			});

			core.view.$watch('selection' + list, async selection => {
				if (!core.view.config.creatureAutoPreview)
					return;

				const first = selection[0];
				if (!first || core.view.isBusy)
					return;

				const creature = get_entry(first);
				if (creature)
					preview_creature(get_chosen_look(creature));
			});

			core.view.$watch(prefix + 'ViewerEquipment', async () => {
				if (equipment_refresh_lock || !active_renderer || !is_character_model || !creature_equipment)
					return;

				await refresh_creature_equipment();
			}, { deep: true });

			options.mounted?.(preview_creature);

			core.events.on('toggle-uv-layer', (layer_name) => {
				modelViewerUtils.toggle_uv_layer(state, active_renderer, layer_name);
			});
		},

		getActiveRenderer: () => active_renderer
	};
};

module.exports = { create_creature_tab, get_list };
