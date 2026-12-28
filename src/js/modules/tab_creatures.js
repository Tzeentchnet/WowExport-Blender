/*!
	Part of wow.export (https://github.com/Kruithne/wow.export), License: MIT
	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */
const core = require('../core');
const ExportHelper = require('../casc/export-helper');
const DBCreatureList = require('../db/caches/DBCreatureList');
const { create_creature_tab, get_list } = require('../ui/creature-tab');

module.exports = create_creature_tab({
	label: 'Creatures',
	icon: 'nessy.svg',
	prefix: 'creature',
	list: 'Creatures',
	element: 'creature',

	get_unit: () => 'creature',
	find_entry: DBCreatureList.get_creature_by_id,
	get_file: creature => 'creatures/' + ExportHelper.sanitizeFilename(creature.name),

	load: async () => {
		const creatures = [...DBCreatureList.get_all_creatures().values()];
		if (core.view.config.creatureViewerShowAll)
			creatures.push(...DBCreatureList.get_unknown_creatures());

		core.view.listfileCreatures = get_list(creatures);
	}
});
