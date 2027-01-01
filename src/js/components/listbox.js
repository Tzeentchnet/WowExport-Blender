/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>
	License: MIT

	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */

const path = require('path');
const { toRaw } = require('vue/dist/vue.cjs.js');
const core = require('../core');
const FileTree = require('../ui/file-tree');
const { filter_list } = require('../ui/list-filter');

const FILTER_DEBOUNCE_MS = 200;

// with more results than this, folders stay closed while searching
const MAX_OPEN_RESULTS = 50000;

const fid_filter = (e) => {
	const start = e.indexOf(' [');
	const end = e.lastIndexOf(']');

	if (start > -1 && end > -1)
		return e.substring(start + 2, end);

	return e;
};

module.exports = {
	/**
	 * items: Item entries displayed in the list.
	 * filter: Optional reactive filter for items.
	 * selection: Reactive selection controller.
	 * single: If set, only one entry can be selected.
	 * keyinput: If true, listbox registers for keyboard input.
	 * regex: If true, filter will be treated as a regular expression.
	 * copymode: Defines the behavior of CTRL + C.
	 * pasteselection: If true, CTRL + V will load a selection.
	 * copytrimwhitespace: If true, whitespace is trimmed from copied paths.
	 * includefilecount: If true, includes a file counter on the component.
	 * unittype: Unit name for what the listbox contains. Used with includefilecount.
	 * override: If provided, used as an override listfile.
	 * disable: If provided, used as reactive disable flag.
	 * persistscrollkey: If provided, enables scroll position persistence with this key.
	 * quickfilters: Array of file extensions for quick filter links (e.g., ['m2', 'wmo']).
	 * folders: If true, items are files which can also be shown by folder. This requires unittype.
	 */
	props: ['items', 'filter', 'selection', 'single', 'keyinput', 'regex', 'copymode', 'pasteselection', 'copytrimwhitespace', 'includefilecount', 'unittype', 'override', 'disable', 'persistscrollkey', 'quickfilters', 'nocopy', 'folders'],
	emits: ['update:selection', 'update:filter', 'contextmenu'],

	/**
	 * Reactive instance data.
	 */
	data: function() {
		return {
			scroll: 0,
			scrollRel: 0,
			isScrolling: false,
			slotCount: 1,
			lastSelectItem: null,
			debouncedFilter: null,
			filterTimeout: null,
			scrollPositionRestored: false,
			activeQuickFilter: null,

			// paths of folders that the user opened, and of those which are not as they are by
			// default while searching
			openFolders: new Set(),
			toggledResults: new Set()
		}
	},

	/**
	 * Invoked when the component is mounted.
	 * Used to register global listeners and resize observer.
	 */
	mounted: function() {
		this.onMouseMove = e => this.moveMouse(e);
		this.onMouseUp = e => this.stopMouse(e);
		this.onPaste = e => this.handlePaste(e);

		document.addEventListener('mousemove', this.onMouseMove);
		document.addEventListener('mouseup', this.onMouseUp);

		if (this.keyinput)
			this.onKeyDown = e => this.handleKey(e);

		// Register observer for layout changes.
		this.observer = new ResizeObserver(() => this.resize());
		this.observer.observe(this.$refs.root);

		this.debouncedFilter = this.filter;

		if (this.persistscrollkey) {
			this.$nextTick(() => {
				const saved_state = core.getScrollPosition(this.persistscrollkey);
				if (saved_state && this.filteredItems.length > 0 && this.$refs.root && this.$refs.scroller) {
					this.scrollRel = saved_state.scrollRel || 0;
					this.scroll = (this.$refs.root.clientHeight - (this.$refs.scroller.clientHeight)) * this.scrollRel;
					this.recalculateBounds();
				}
			});
		}
	},

	/**
	 * Invoked when the component is activated (keep-alive).
	 * Registers keyboard and paste listeners.
	 */
	activated: function() {
		document.addEventListener('paste', this.onPaste);

		if (this.keyinput)
			document.addEventListener('keydown', this.onKeyDown);
	},

	/**
	 * Invoked when the component is deactivated (keep-alive).
	 * Unregisters keyboard and paste listeners.
	 */
	deactivated: function() {
		document.removeEventListener('paste', this.onPaste);

		if (this.keyinput)
			document.removeEventListener('keydown', this.onKeyDown);
	},

	/**
	 * Invoked when the component is destroyed.
	 * Used to unregister global mouse listeners and resize observer.
	 */
	beforeUnmount: function() {
		// Save final scroll position if persistence is enabled
		if (this.persistscrollkey)
			core.saveScrollPosition(this.persistscrollkey, this.scrollRel, this.scrollIndex);

		// Unregister global mouse/keyboard listeners.
		document.removeEventListener('mousemove', this.onMouseMove);
		document.removeEventListener('mouseup', this.onMouseUp);
		document.removeEventListener('paste', this.onPaste);

		if (this.keyinput)
			document.removeEventListener('keydown', this.onKeyDown);

		// Disconnect resize observer.
		this.observer.disconnect();

		clearTimeout(this.filterTimeout);
	},

	watch: {
		filter: function(newFilter) {
			clearTimeout(this.filterTimeout);

			this.filterTimeout = setTimeout(() => {
				this.debouncedFilter = newFilter;
				this.filterTimeout = null;
			}, FILTER_DEBOUNCE_MS);
		},

		debouncedFilter: function() {
			this.toggledResults = new Set();
		},

		filteredItems: function(newItems) {
			if (this.persistscrollkey && newItems.length > 0) {
				this.$nextTick(() => {
					const saved_state = core.getScrollPosition(this.persistscrollkey);
					if (saved_state && !this.scrollPositionRestored) {
						this.scrollRel = saved_state.scrollRel || 0;
						this.scroll = (this.$refs.root.clientHeight - (this.$refs.scroller.clientHeight)) * this.scrollRel;
						this.recalculateBounds();
						this.scrollPositionRestored = true;
					}
				});
			}
		}
	},

	computed: {
		/**
		 * Offset of the scroll widget in pixels.
		 * Between 0 and the height of the component.
		 */
		scrollOffset: function() {
			return (this.scroll) + 'px';
		},

		/**
		 * Index which array reading should start at, based on the current
		 * relative scroll and the overal item count. Value is dynamically
		 * capped based on slot count to prevent empty slots appearing.
		 */
		scrollIndex: function() {
			return Math.round((this.rows.length - this.slotCount) * this.scrollRel);
		},

		/**
		 * Returns the active item list to
		 * @returns 
		 */
		itemList: function() {
			return this.override?.length > 0 ? this.override : this.items;
		},

		/**
		 * Reactively filtered version of the underlying data array.
		 * Uses debounced filter to prevent UI stuttering on large datasets.
		 */
		filteredItems: function() {
			let res = this.itemList;

			// apply text filter
			if (this.debouncedFilter)
				res = filter_list(res, this.debouncedFilter, this.regex);

			// apply quick filter
			if (this.activeQuickFilter) {
				const pattern = new RegExp(`\\.${this.activeQuickFilter.toLowerCase()}(\\s\\[\\d+\\])?$`, 'i');
				res = res.filter(e => e.match(pattern));
			}

			let hasChanges = false;
			const newSelection = this.selection.filter((item) => {
				const includes = res.includes(item);

				if (!includes)
					hasChanges = true;

				return includes;
			});

			if (hasChanges)
				this.$emit('update:selection', newSelection);

			return res;
		},

		/**
		 * If items are shown by folder.
		 */
		isTree: function() {
			return Boolean(this.folders && core.view.config.listboxTreeView);
		},

		/**
		 * If this only has what the user is searching for.
		 */
		isSearching: function() {
			return this.override?.length > 0 || Boolean(this.debouncedFilter?.trim());
		},

		fileTree: function() {
			return new FileTree(toRaw(this.filteredItems));
		},

		/**
		 * Everything that can be scrolled to, which are items, or folders along with the files in them.
		 */
		rows: function() {
			if (!this.isTree)
				return this.filteredItems;

			if (!this.isSearching)
				return this.fileTree.get_rows(folder => this.openFolders.has(folder));

			const is_open = this.filteredItems.length <= MAX_OPEN_RESULTS;
			return this.fileTree.get_rows(folder => this.toggledResults.has(folder) !== is_open);
		},

		/**
		 * Dynamic array of items which should be displayed from the underlying
		 * data array. Reactively updates based on scroll and data.
		 */
		displayItems: function() {
			return this.rows.slice(this.scrollIndex, this.scrollIndex + this.slotCount);
		},

		/**
		 * Weight (0-1) of a single item.
		 */
		itemWeight: function() {
			return 1 / this.rows.length;
		}
	},

	methods: {
		/**
		 * Get the item of a row, which folders do not have.
		 */
		getRowItem: function(row) {
			return this.isTree ? row?.item : row;
		},

		/**
		 * Get the index of the row of an item, or -1 if it is not visible.
		 * @param {string} item
		 */
		getRowIndex: function(item) {
			return this.isTree ? this.rows.findIndex(row => row.item === item) : this.rows.indexOf(item);
		},

		/**
		 * Change what is visible without moving the first row away from where it is.
		 * @param {function} change
		 */
		keepScrollIndex: function(change) {
			const index = this.scrollIndex;
			change();

			const hidden = Math.max(0, this.rows.length - this.slotCount);
			this.scrollRel = hidden === 0 ? 0 : Math.min(1, index / hidden);
			this.scroll = (this.$refs.root.clientHeight - this.$refs.scroller.clientHeight) * this.scrollRel;
			this.recalculateBounds();
		},

		/**
		 * Invoked when a user clicks on a folder.
		 * @param {string} folder
		 */
		toggleFolder: function(folder) {
			this.keepScrollIndex(() => {
				const folders = this.isSearching ? this.toggledResults : this.openFolders;
				if (!folders.delete(folder))
					folders.add(folder);
			});
		},

		/**
		 * Switch between folders and a list of all files.
		 */
		toggleTree: function() {
			core.view.config.listboxTreeView = !core.view.config.listboxTreeView;
			this.scroll = 0;
			this.recalculateBounds();
		},

		/**
		 * Invoked by a ResizeObserver when the main component node
		 * is resized due to layout changes.
		 */
		resize: function() {
			this.scroll = (this.$refs.root.clientHeight - (this.$refs.scroller.clientHeight)) * this.scrollRel;
			this.slotCount = Math.floor(this.$refs.root.clientHeight / 26);
		},

		/**
		 * Restricts the scroll offset to prevent overflowing and
		 * calculates the relative (0-1) offset based on the scroll.
		 */
		recalculateBounds: function() {
			const max = this.$refs.root.clientHeight - (this.$refs.scroller.clientHeight);
			this.scroll = Math.min(max, Math.max(0, this.scroll));
			this.scrollRel = this.scroll / max;
			
			if (this.persistscrollkey)
				core.saveScrollPosition(this.persistscrollkey, this.scrollRel, this.scrollIndex);
		},

		/**
		 * Invoked when a mouse-down event is captured on the scroll widget.
		 * @param {MouseEvent} e 
		 */
		startMouse: function(e) {
			this.scrollStartY = e.clientY;
			this.scrollStart = this.scroll;
			this.isScrolling = true;
		},

		/**
		 * Invoked when a mouse-move event is captured globally.
		 * @param {MouseEvent} e 
		 */
		moveMouse: function(e) {
			if (this.isScrolling) {
				this.scroll = this.scrollStart + (e.clientY - this.scrollStartY);
				this.recalculateBounds();
			}
		},

		/**
		 * Invoked when a mouse-up event is captured globally.
		 */
		stopMouse: function() {
			this.isScrolling = false;
		},

		/**
		 * Invoked when a user attempts to paste a selection.
		 * @param {ClipboardEvent} e 
		 */
		handlePaste: function(e) {
			if (this.disable)
				return;

			// Paste selection must be enabled for this feature.
			if (!this.pasteselection)
				return;

			// Replace the current selection with one from the clipboard.
			const entries = e.clipboardData.getData('text').split(/\r?\n/).filter(i => this.itemList.includes(i));
			const newSelection = this.selection.slice();
			newSelection.splice(0);
			newSelection.push(...entries);
			this.$emit('update:selection', newSelection);
		},

		/**
		 * Invoked when a mouse-wheel event is captured on the component node.
		 * @param {WheelEvent} e
		 */
		wheelMouse: function(e) {
			const weight = this.$refs.root.clientHeight - (this.$refs.scroller.clientHeight);
			const child = this.$refs.root.querySelector('.item');

			if (child !== null) {
				const scrollCount = core.view.config.scrollSpeed === 0 ?  
					Math.floor(this.$refs.root.clientHeight / child.clientHeight) : 
					core.view.config.scrollSpeed;
				const direction = e.deltaY > 0 ? 1 : -1;
				this.scroll += ((scrollCount * this.itemWeight) * weight) * direction;
				this.recalculateBounds();
			}
		},

		/**
		 * Invoked when a keydown event is fired.
		 * @param {KeyboardEvent} e 
		 */
		handleKey: function(e) {
			// If document.activeElement is the document body, then we can safely assume
			// the user is not focusing anything, and can intercept keyboard input.
			if (document.activeElement !== document.body)
				return;

			// User hasn't selected anything in the listbox yet.
			if (!this.lastSelectItem)
				return;

			if (e.key === 'c' && (e.ctrlKey || e.metaKey)) {
				if (this.nocopy)
					return;

				// Copy selection to clipboard.
				let entries = this.selection.slice();
				if (this.copymode == 'DIR')
					entries = entries.map(e => path.dirname(e));
				else if (this.copymode == 'FID')
					entries = entries.map(fid_filter);

				// Remove whitespace from paths to keep consistency with exports.
				if (this.copytrimwhitespace)
					entries = entries.map(e => e.replace(/\s/g, ''));

				nw.Clipboard.get().set(entries.join('\n'), 'text');
			} else {
				if (this.disable)
					return;

				// Arrow keys.
				const isArrowUp = e.key === 'ArrowUp';
				const isArrowDown = e.key === 'ArrowDown';
				if (isArrowUp || isArrowDown) {
					const delta = isArrowUp ? -1 : 1;

					// Move/expand selection one.
					let nextIndex = this.getRowIndex(this.lastSelectItem) + delta;
					while (this.isTree && this.rows[nextIndex]?.folder !== undefined)
						nextIndex += delta;

					const next = this.getRowItem(this.rows[nextIndex]);
					if (next) {
						const lastViewIndex = isArrowUp ? this.scrollIndex : this.scrollIndex + this.slotCount;
						let diff = Math.abs(nextIndex - lastViewIndex);
						if (isArrowDown)
							diff += 1;

						if ((isArrowUp && nextIndex < lastViewIndex) || (isArrowDown && nextIndex >= lastViewIndex)) {
							const weight = this.$refs.root.clientHeight - (this.$refs.scroller.clientHeight);
							this.scroll += ((diff * this.itemWeight) * weight) * delta;
							this.recalculateBounds();
						}

						const newSelection = this.selection.slice();

						if (!e.shiftKey || this.single)
							newSelection.splice(0);

						newSelection.push(next);
						this.lastSelectItem = next;
						this.$emit('update:selection', newSelection);
					}
				}
			}
		},

		/**
		 * Invoked when a user selects an item in the list.
		 * @param {string} item
		 * @param {MouseEvent} e
		 */
		selectItem: function(item, event) {
			if (this.disable)
				return;

			const checkIndex = this.selection.indexOf(item);
			const newSelection = this.selection.slice();

			if (this.single) {
				// Listbox is in single-entry mode, replace selection.
				if (checkIndex === -1) {
					newSelection.splice(0);
					newSelection.push(item);
				}

				this.lastSelectItem = item;
			} else {
				if (event.ctrlKey || event.metaKey) {
					// Ctrl-key (or Cmd-key) held, so allow multiple selections.
					if (checkIndex > -1)
						newSelection.splice(checkIndex, 1);
					else
						newSelection.push(item);
				} else if (event.shiftKey) {
					// Shift-key held, select a range.
					if (this.lastSelectItem && this.lastSelectItem !== item) {
						const thisSelectIndex = this.getRowIndex(item);
						const lastVisibleIndex = this.getRowIndex(this.lastSelectItem);
						const lastSelectIndex = lastVisibleIndex === -1 ? thisSelectIndex : lastVisibleIndex;

						const delta = Math.abs(lastSelectIndex - thisSelectIndex);
						const lowest = Math.min(lastSelectIndex, thisSelectIndex);
						const range = this.rows.slice(lowest, lowest + delta + 1).map(row => this.getRowItem(row)).filter(item => item !== undefined);

						for (const select of range) {
							if (newSelection.indexOf(select) === -1)
								newSelection.push(select);
						}
					}
				} else if (checkIndex === -1 || (checkIndex > -1 && newSelection.length > 1)) {
					// Normal click, replace entire selection.
					newSelection.splice(0);
					newSelection.push(item);
				}

				this.lastSelectItem = item;
			}

			this.$emit('update:selection', newSelection);
		},

		/**
		 * Invoked when a quick filter link is clicked.
		 * @param {string} ext - File extension (e.g., 'm2', 'wmo')
		 */
		applyQuickFilter: function(ext) {
			if (this.activeQuickFilter === ext)
				this.activeQuickFilter = null;
			else
				this.activeQuickFilter = ext;
		},

		/**
		 * Invoked when a user right-clicks an item in the list.
		 * @param {string} item
		 * @param {MouseEvent} event
		 */
		handleContextMenu: function(item, event) {
			event.preventDefault();

			if (this.disable)
				return;

			// select item if not already in selection
			if (!this.selection.includes(item)) {
				const newSelection = this.selection.slice();
				newSelection.splice(0);
				newSelection.push(item);
				this.lastSelectItem = item;
				this.$emit('update:selection', newSelection);
			}

			this.$emit('contextmenu', {
				item,
				selection: this.selection.includes(item) ? this.selection : [item],
				event
			});
		}
	},

	/**
	 * HTML mark-up to render for this component.
	 */
	template: `<div><div ref="root" class="ui-listbox" @wheel="wheelMouse">
		<div class="scroller" ref="scroller" @mousedown="startMouse" :class="{ using: isScrolling }" :style="{ top: scrollOffset }"><div></div></div>
		<template v-if="isTree">
			<div v-for="row in displayItems" class="item" :class="{ folder: row.folder, open: row.is_open, selected: !row.folder && selection.includes(row.item) }" :style="{ paddingLeft: (8 + row.depth * 16) + 'px' }" :title="row.folder ? row.folder.path : row.item" @click="row.folder ? toggleFolder(row.folder.path) : selectItem(row.item, $event)" @contextmenu="row.folder ? $event.preventDefault() : handleContextMenu(row.item, $event)">
				{{ row.name }} <span v-if="row.folder" class="folder-count">{{ row.folder.items.length }}</span>
			</div>
		</template>
		<template v-else>
			<div v-for="(item, i) in displayItems" class="item" @click="selectItem(item, $event)" @contextmenu="handleContextMenu(item, $event)" :class="{ selected: selection.includes(item) }">
				<span v-for="(sub, si) in item.split('\\31')" :class="'sub sub-' + si" :data-item="sub">{{ sub }}</span>
			</div>
		</template>
	</div>
	<div class="list-status" v-if="unittype" :class="{ 'with-quick-filters': folders || quickfilters && quickfilters.length > 0 }">
		<span>{{ filteredItems.length }} {{ unittype + (filteredItems.length != 1 ? 's' : '') }} found. {{ selection.length > 0 ? ' (' + selection.length + ' selected)' : '' }}</span>
		<span v-if="folders || quickfilters && quickfilters.length > 0" class="quick-filters">
			<template v-if="quickfilters && quickfilters.length > 0">Quick filter: <template v-for="(ext, index) in quickfilters" :key="ext"><a @click="applyQuickFilter(ext)" :class="{ active: activeQuickFilter === ext }">{{ ext.toUpperCase() }}</a><span v-if="index < quickfilters.length - 1"> / </span></template></template>
			<a v-if="folders" class="folder-toggle" @click="toggleTree" :class="{ active: isTree }" title="Show files by folder">Folders</a>
		</span>
	</div></div>`
};
