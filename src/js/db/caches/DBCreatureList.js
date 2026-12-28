/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>
	License: MIT

	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */
const log = require('../../log');
const db2 = require('../../casc/db2');
const creature_cache = require('../../casc/creature-cache');
const DBCreatures = require('./DBCreatures');

// a creature that is only known by what it looks like.
const DISPLAY_ID_PATTERN = /^display:(\d+)$/i;

const creatures = new Map();
let is_initialized = false;

const initialize_creature_list = async () => {
	if (is_initialized)
		return;

	log.write('Loading creature list...');

	for (const [id, row] of await db2.Creature.getAllRows()) {
		const name = row.Name_lang;
		if (!name || name.length === 0)
			continue;

		let display_id = 0;
		for (const did of row.DisplayID) {
			if (did > 0) {
				display_id = did;
				break;
			}
		}

		const always_items = row.AlwaysItem?.filter(e => e > 0) ?? [];

		creatures.set(id, {
			id,
			name,
			displayID: display_id,
			always_items
		});
	}

	// the game files only have some of the creatures, especially in Classic. The others are sent by the server.
	for (const [id, { name, display_ids }] of await creature_cache.get_creatures()) {
		if (creatures.has(id))
			continue;

		creatures.set(id, {
			id,
			name,
			displayID: display_ids.find(did => did > 0) ?? 0,
			always_items: []
		});
	}

	log.write('Loaded %d creatures', creatures.size);
	is_initialized = true;
};

const get_all_creatures = () => {
	return creatures;
};

const create_unknown_creature = (display_id) => ({
	id: 'display:' + display_id,
	name: 'Unknown creature ' + display_id,
	displayID: display_id,
	always_items: []
});

/**
 * Get what the game has models for, but no name. DBCreatures has to be loaded for this.
 * @returns {object[]} the same as other creatures, but with IDs such as display:3167.
 */
const get_unknown_creatures = () => {
	const known_ids = new Set([...creatures.values()].map(creature => creature.displayID));
	return [...DBCreatures.getDisplayIDs()].filter(id => !known_ids.has(id)).map(create_unknown_creature);
};

/**
 * Get a creature by its ID, or by that of its look, such as display:3167.
 * @param {number|string} id
 * @returns {object|undefined}
 */
const get_creature_by_id = (id) => {
	const match = DISPLAY_ID_PATTERN.exec(id);
	if (match === null)
		return creatures.get(Number(id));

	const display_id = Number(match[1]);
	for (const creature of creatures.values()) {
		if (creature.displayID === display_id)
			return creature;
	}

	return DBCreatures.getFileDataIDByDisplayID(display_id) !== undefined ? create_unknown_creature(display_id) : undefined;
};

module.exports = {
	initialize_creature_list,
	get_all_creatures,
	get_unknown_creatures,
	get_creature_by_id
};
