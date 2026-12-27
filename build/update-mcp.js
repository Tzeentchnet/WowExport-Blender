/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// Creates mcp/server.json from the API in src/js/api. The MCP server includes this file, to be able
// to tell AI assistants what there is without starting the application. Run it after changing
// operations of the API, with `npm run update-mcp`. The tests check that this was done.
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'mcp', 'server.json');

// assistants are given this along with the tools, so it is only for what concerns several of them.
const INSTRUCTIONS = [
	'Finds and exports 3D models, creatures, NPCs, characters, mounts, pets, textures, sounds, maps and data tables of World of Warcraft, using the game that is installed on this computer. It is done by the WowExport-Blender application, which is opened when a tool is used and stays open.',
	'Call open_game first, which without parameters opens the version that was used last.',
	'Look things up with the search and describe tools before exporting them, as names have to be exact. If several of them could be what the user wants, compare them with the preview tools, or describe_sounds for sounds. Exports are the only tools which write files, all of which are inside of the export directory, or of other folders that the user allows in the settings, see get_status. Export everything that belongs together with one call, which is faster and reports on each item.',
	'If a tool fails with the code BUSY, the user is using the application, so wait or ask before trying again.'
].join('\n\n');

/**
 * Convert parameters to JSON Schema. The API never allows others, which this has to be told.
 * @param {object} schema
 * @returns {object}
 */
const convert_schema = (schema) => {
	const result = { ...schema };

	if (schema.items)
		result.items = convert_schema(schema.items);

	if (schema.type === 'object') {
		result.properties = Object.fromEntries(Object.entries(schema.properties).map(([key, property]) => [key, convert_schema(property)]));
		result.additionalProperties = false;
	}

	return result;
};

/**
 * Describe the operations of the API as tools.
 * @param {Object<string, Operation>} operations
 * @returns {{ instructions: string, tools: object[] }}
 */
const create_description = (operations) => ({
	instructions: INSTRUCTIONS,
	tools: Object.entries(operations).map(([name, { title, description, changes, params }]) => ({
		name,
		title,
		description,
		inputSchema: convert_schema(params),
		annotations: {
			readOnlyHint: changes === undefined,

			// exports can replace files of previous ones.
			...(changes !== undefined && { destructiveHint: changes === 'files', idempotentHint: true }),
			openWorldHint: false
		}
	}))
});

const format = description => JSON.stringify(description, null, '\t') + '\n';

module.exports = { FILE, create_description, format };

if (require.main === module) {
	const { require_source } = require('../tests/headless');
	const { operations } = require_source('api');
	fs.writeFileSync(FILE, format(create_description(operations)));
	console.log('Updated %s with %d tools', FILE, Object.keys(operations).length);
	process.exit();
}
