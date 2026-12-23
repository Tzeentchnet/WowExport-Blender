/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const Checkboxlist = require('./checkboxlist');

/**
 * A checkbox list which can be filtered. Everything in the list can be toggled at once, which
 * only applies to the items that match the filter.
 */
module.exports = {
	components: { Checkboxlist },

	/**
	 * items: Item entries displayed in the list.
	 */
	props: ['items'],

	/**
	 * Reactive instance data.
	 */
	data: function() {
		return {
			filter: ''
		}
	},

	watch: {
		/**
		 * Invoked when the list is for something else, such as another model.
		 */
		items: function() {
			this.filter = '';
		}
	},

	computed: {
		/**
		 * Items which match the filter.
		 */
		filteredItems: function() {
			const filter = this.filter.trim().toLowerCase();
			if (filter.length === 0)
				return this.items;

			return this.items.filter(item => String(item.label).toLowerCase().includes(filter));
		},

		/**
		 * If only some of the items may be shown.
		 */
		isFiltered: function() {
			return this.filteredItems !== this.items;
		}
	},

	methods: {
		/**
		 * Check or uncheck all items which match the filter.
		 * @param {boolean} state
		 */
		setAll: function(state) {
			for (const item of this.filteredItems)
				item.checked = state;
		}
	},

	/**
	 * HTML mark-up to render for this component.
	 */
	template: `<div class="ui-filtered-checkboxlist">
		<input type="text" v-model="filter" placeholder="Filter..."/>
		<Checkboxlist :items="filteredItems"></Checkboxlist>
		<div class="list-toggles">
			<a @click="setAll(true)">{{ isFiltered ? 'Enable' : 'Enable All' }}</a> / <a @click="setAll(false)">{{ isFiltered ? 'Disable Shown' : 'Disable All' }}</a>
		</div>
	</div>`
};
