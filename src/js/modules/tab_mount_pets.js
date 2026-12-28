/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// This is the Creatures tab for what players can collect. Mounts and pets are listed separately,
// as they can have the same ID and different things to filter by.
const core = require('../core');
const DBCreatures = require('../db/caches/DBCreatures');
const DBMountsAndPets = require('../db/caches/DBMountsAndPets');
const creature_model = require('../ui/creature-model');
const { create_creature_tab, get_list } = require('../ui/creature-tab');

const { SOURCES, MOUNT_TYPES, PET_FAMILIES } = DBMountsAndPets;

const OTHER = 'other';

const FILTERS = {
	source: { name: 'Source', values: SOURCES, get_values: entry => [entry.source ?? OTHER] },
	type: { name: 'Type', values: MOUNT_TYPES, get_values: entry => entry.mount_types ?? [OTHER] },
	family: { name: 'Family', values: PET_FAMILIES, get_values: entry => [entry.pet_family ?? OTHER] }
};

const KIND_FILTERS = {
	mount: ['source', 'type'],
	pet: ['source', 'family']
};

// what is in the preview, with the look that was chosen for it
let active_entry = null;

const get_entries = (kind) => kind === 'mount' ? DBMountsAndPets.get_all_mounts() : DBMountsAndPets.get_all_pets();

const get_visible_entries = (kind) => [...get_entries(kind).values()].filter(entry => !entry.is_hidden);

const get_label = (value) => value.split('_').map(word => word[0].toUpperCase() + word.slice(1)).join(' ');

const create_filters = (kind) => {
	const entries = get_visible_entries(kind);

	return KIND_FILTERS[kind].map(id => {
		const { name, values, get_values } = FILTERS[id];
		const used = new Set(entries.flatMap(get_values));
		const options = [...values, OTHER].filter(value => used.has(value));
		return { id, name, options: options.map(value => ({ value, label: get_label(value), checked: true })) };
	});
};

const update_list = () => {
	const kind = core.view.mountPetKind;
	const filters = core.view.mountPetFilters[kind].map(({ id, options }) => {
		const checked = new Set(options.filter(option => option.checked).map(option => option.value));
		return entry => FILTERS[id].get_values(entry).some(value => checked.has(value));
	});

	core.view.listfileMountPets = get_list(get_visible_entries(kind).filter(entry => filters.every(is_match => is_match(entry))));
};

const get_look_label = (display_id) => {
	const file_data_id = DBCreatures.getFileDataIDByDisplayID(display_id);
	const skin = file_data_id ? creature_model.get_creature_skins({ displayID: display_id }, file_data_id).skin : undefined;
	return skin?.display.ID === display_id ? skin.label : 'Look (' + display_id + ')';
};

const show_details = (entry) => {
	// keep the list if only the look has changed, so that it stays where it was scrolled to.
	if (active_entry?.kind !== entry.kind || active_entry.id !== entry.id) {
		const display_ids = entry.display_ids.length > 1 ? entry.display_ids : [];
		core.view.mountPetLooks = display_ids.map(display_id => ({ display_id, label: get_look_label(display_id) }));
		core.view.mountPetDetails = entry;
	}

	active_entry = entry;
	core.view.mountPetLooksSelection = core.view.mountPetLooks.filter(look => look.display_id === entry.displayID);
};

module.exports = create_creature_tab({
	label: 'Mounts & Pets',
	icon: 'paw.svg',
	prefix: 'mountPet',
	list: 'MountPets',
	element: 'mount-pet',

	get_unit: () => core.view.mountPetKind,
	find_entry: id => get_entries(core.view.mountPetKind).get(Number(id)),
	get_file: creature_model.get_mount_or_pet_file,
	on_preview: show_details,

	load_steps: 1,
	load: async () => {
		await core.progressLoadingScreen('Loading mounts and pets...');
		await DBMountsAndPets.initialize_mounts_and_pets();

		core.view.mountPetFilters = { mount: create_filters('mount'), pet: create_filters('pet') };
		update_list();
	},

	sidebar: `
		<ul class="ui-multi-button">
			<li :class="{ selected: $core.view.mountPetKind === 'mount' }" @click="$core.view.mountPetKind = 'mount'">Mounts</li>
			<li :class="{ selected: $core.view.mountPetKind === 'pet' }" @click="$core.view.mountPetKind = 'pet'">Pets</li>
		</ul>
		<template v-if="$core.view.mountPetLooks.length > 0">
			<span class="header">Looks</span>
			<component :is="$components.Listboxb" :items="$core.view.mountPetLooks" v-model:selection="$core.view.mountPetLooksSelection" :single="true" :disable="$core.view.isBusy > 0"></component>
		</template>
		<span class="header">Filter</span>
		<div class="decor-category-list">
			<div v-for="group in $core.view.mountPetFilters[$core.view.mountPetKind]" :key="group.id">
				<div class="sidebar-checklist-category" @click="toggle_filter_group(group)">{{ group.name }}</div>
				<div class="sidebar-checklist">
					<div v-for="option in group.options" :key="option.value" class="sidebar-checklist-item" :class="{ selected: option.checked }" @click="option.checked = !option.checked">
						<input type="checkbox" v-model="option.checked" @click.stop/>
						<span>{{ option.label }}</span>
					</div>
				</div>
			</div>
		</div>
		<div class="list-toggles">
			<a @click="set_all_filters(true)">Enable All</a> / <a @click="set_all_filters(false)">Disable All</a>
		</div>
	`,

	overlay: `
		<div v-if="$core.view.mountPetDetails && !$core.view.mountPetTexturePreviewURL" id="mount-pet-details" :class="{ 'above-ribbon': $core.view.config.modelViewerShowTextures && $core.view.textureRibbonStack.length > 0 }">
			<b>{{ $core.view.mountPetDetails.name }}</b>
			<div v-if="$core.view.mountPetDetails.source_text">{{ $core.view.mountPetDetails.source_text }}</div>
			<i v-if="$core.view.mountPetDetails.description">{{ $core.view.mountPetDetails.description }}</i>
		</div>
	`,

	methods: {
		toggle_filter_group(group) {
			const is_checked = !group.options.every(option => option.checked);
			for (const option of group.options)
				option.checked = is_checked;
		},

		set_all_filters(is_checked) {
			for (const { options } of core.view.mountPetFilters[core.view.mountPetKind]) {
				for (const option of options)
					option.checked = is_checked;
			}
		}
	},

	mounted: (preview) => {
		core.view.$watch('mountPetFilters', update_list, { deep: true });

		core.view.$watch('mountPetKind', () => {
			// a mount and a pet can have the same name and ID.
			core.view.selectionMountPets = [];
			update_list();
		});

		core.view.$watch('mountPetLooksSelection', ([look]) => {
			if (look !== undefined && look.display_id !== active_entry.displayID)
				preview({ ...active_entry, displayID: look.display_id });
		});
	}
});
