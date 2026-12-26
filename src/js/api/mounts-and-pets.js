/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// Mounts and pets are found here, but described and exported as creatures. As their IDs are not those
// of creatures, they are referred to as mount:ID and pet:ID, followed by :display_id for another look.
const DBMountsAndPets = require('../db/caches/DBMountsAndPets');
const ApiError = require('./api-error');
const { get_page_params } = require('./params');
const { search, get_page } = require('./search');
const { get_game } = require('./game');

const { SOURCES, PET_FAMILIES, MOUNT_TYPES } = DBMountsAndPets;

const REFERENCE_PATTERN = /^(mount|pet):(\d+)(?::(\d+))?$/i;

// one pet has hundreds of looks.
const MAX_LISTED_LOOKS = 50;

const load_data = async (context) => {
	context.on_progress({ message: 'Loading mounts and pets...' });
	await DBMountsAndPets.initialize_mounts_and_pets();
};

/**
 * Get what to use for a mount or pet wherever a creature is needed.
 * @param {MountOrPet} entry
 * @param {number} [display_id]
 * @returns {string}
 */
const get_reference = (entry, display_id = entry.displayID) => {
	return entry.kind + ':' + entry.id + (display_id === entry.display_ids[0] ? '' : ':' + display_id);
};

/**
 * Find a mount or pet.
 * @param {string|number} reference
 * @param {{ on_progress: function }} context
 * @returns {Promise<MountOrPet|undefined>} Undefined if the reference is not one of a mount or pet
 */
const find_mount_or_pet = async (reference, context) => {
	const match = String(reference).trim().match(REFERENCE_PATTERN);
	if (match === null)
		return undefined;

	await load_data(context);

	const kind = match[1].toLowerCase();
	const entry = (kind === 'mount' ? DBMountsAndPets.get_all_mounts() : DBMountsAndPets.get_all_pets()).get(Number(match[2]));
	if (entry === undefined)
		throw new ApiError('NOT_FOUND', 'There is no ' + kind + ' with the ID ' + match[2] + ', use search_mounts_and_pets to find it.');

	if (match[3] === undefined)
		return entry;

	const display_id = Number(match[3]);
	if (!entry.display_ids.includes(display_id))
		throw new ApiError('NOT_FOUND', entry.name + ' does not have the look ' + display_id + '.', { looks: get_page(entry.display_ids, { limit: MAX_LISTED_LOOKS }, id => get_reference(entry, id)) });

	return { ...entry, displayID: display_id };
};

/**
 * Describe a mount or pet the way it is listed.
 * @param {MountOrPet} entry
 * @returns {object}
 */
const describe_mount_or_pet = (entry) => ({
	creature: get_reference(entry),
	name: entry.name,
	kind: entry.kind,
	source: entry.source,
	source_text: entry.source_text.replaceAll('\n', '; ') || undefined,
	mount_types: entry.mount_types,
	pet_family: entry.pet_family,
	look_count: entry.display_ids.length > 1 ? entry.display_ids.length : undefined,
	is_hidden: entry.is_hidden || undefined
});

/**
 * Describe what a mount or pet can look like, if there is more than one.
 * @param {MountOrPet} entry
 * @param {function(number): object} describe_look - Gets details for the ID of a display
 * @returns {{ total: number, items: object[] }|undefined}
 */
const describe_looks = (entry, describe_look) => {
	if (entry.display_ids.length <= 1)
		return undefined;

	return get_page(entry.display_ids, { limit: MAX_LISTED_LOOKS }, display_id => ({ creature: get_reference(entry, display_id), ...describe_look(display_id) }));
};

const search_mounts_and_pets = {
	title: 'Search mounts and pets',
	description: 'Find mounts and battle pets which players can collect, by words in their name or in where they come from, such as a boss, vendor or zone. Both are in the language of the game that is open. Use the creature that is returned, such as mount:363, with describe_creature and export_creatures.',
	params: {
		type: 'object',
		properties: {
			query: { type: 'string', default: '', description: 'Words which all have to be in the name or where it comes from, such as "icecrown citadel". Everything that matches the other parameters if left out.' },
			kind: { type: 'string', enum: ['mount', 'pet'], description: 'Both if left out.' },
			source: { type: 'string', enum: SOURCES, description: 'How it can be obtained. Some do not have this, and older versions of the game do not know it for any of them.' },
			mount_type: { type: 'string', enum: MOUNT_TYPES, description: 'What a mount can be used for. Those with ground can not be used for anything else.' },
			pet_family: { type: 'string', enum: PET_FAMILIES },
			include_hidden: { type: 'boolean', default: false, description: 'Include those which players never see in their collection, such as pets of other trainers and unfinished mounts.' },
			...get_page_params(25, 500)
		}
	},

	run: async (params, context) => {
		get_game();

		const { source, mount_type, pet_family } = params;
		const kind = params.kind ?? (mount_type ? 'mount' : pet_family ? 'pet' : undefined);
		if ((mount_type && kind !== 'mount') || (pet_family && kind !== 'pet'))
			throw new ApiError('INVALID', 'mount_type is only for mounts, and pet_family only for pets.');

		await load_data(context);

		const entries = [...DBMountsAndPets.get_all_mounts().values(), ...DBMountsAndPets.get_all_pets().values()].filter(entry => {
			return (kind === undefined || entry.kind === kind)
				&& (source === undefined || entry.source === source)
				&& (mount_type === undefined || entry.mount_types?.includes(mount_type))
				&& (pet_family === undefined || entry.pet_family === pet_family)
				&& (params.include_hidden || !entry.is_hidden);
		});

		const matches = search(entries, params.query, entry => entry.name + '\n' + entry.source_text, entry => entry.name);
		const { total, items } = get_page(matches, params, describe_mount_or_pet);
		return { total, mounts_and_pets: items };
	}
};

module.exports = {
	find_mount_or_pet,
	describe_mount_or_pet,
	describe_looks,
	operations: { search_mounts_and_pets }
};
