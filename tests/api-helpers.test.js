/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { require_source } = require('./headless');

const { validate } = require_source('api/params');
const { search, create_word_rank, suggest, find_common_part, get_page, format_float } = require_source('api/search');
const { get_plain_text } = require_source('db/caches/DBMountsAndPets');

const SCHEMA = {
	type: 'object',
	properties: {
		format: { type: 'string', enum: ['GLB', 'OBJ'] },
		limit: { type: 'integer', minimum: 1, maximum: 10, default: 5 },
		names: { type: 'array', minItems: 1, maxItems: 2, items: { type: ['string', 'integer'], minLength: 1 } },
		options: { type: 'object', properties: { textures: { type: 'boolean' } } }
	},
	required: ['format']
};

test('parameters get defaults, and choices can be in any case', () => {
	assert.deepEqual(validate(SCHEMA, { format: 'glb' }), { format: 'GLB', limit: 5 });
	assert.deepEqual(validate(SCHEMA, { format: 'OBJ', limit: null, names: ['a', 1], options: { textures: false } }), { format: 'OBJ', limit: 5, names: ['a', 1], options: { textures: false } });
});

test('mistakes in parameters are named', () => {
	const get_message = params => {
		try {
			validate(SCHEMA, params);
		} catch (e) {
			assert.equal(e.code, 'INVALID');
			return e.message;
		}

		assert.fail('should not be valid: ' + JSON.stringify(params));
	};

	assert.match(get_message({}), /^format is required$/);
	assert.match(get_message([]), /^params has to be an object$/);
	assert.match(get_message({ format: 'PNG' }), /^format has to be one of GLB, OBJ$/);
	assert.match(get_message({ format: 'GLB', limit: 0 }), /^limit has to be at least 1$/);
	assert.match(get_message({ format: 'GLB', limit: 11 }), /^limit has to be at most 10$/);
	assert.match(get_message({ format: 'GLB', limit: 1.5 }), /^limit has to be a whole number$/);
	assert.match(get_message({ format: 'GLB', names: [] }), /^names has a length of 0, which has to be at least 1$/);
	assert.match(get_message({ format: 'GLB', names: ['a', true] }), /^names\[1\] has to be text or a whole number$/);
	assert.match(get_message({ format: 'GLB', names: [' '] }), /^names\[0\] must not be empty$/);
	assert.match(get_message({ format: 'GLB', options: { texture: true } }), /^There is no parameter options\.texture, only options\.textures$/);
	assert.match(get_message(JSON.parse('{ "format": "GLB", "__proto__": {} }')), /^There is no parameter __proto__/);
});

test('searches find all words and start with the closest match', () => {
	const files = ['creature/murloc/babymurloc.m2', 'creature/murloc/murloc.m2', 'creature/murloc/murloccostume.m2', 'creature/wolf/wolf.m2'];
	const get_name = file => file.slice(file.lastIndexOf('/') + 1, -3);

	assert.deepEqual(search(files, 'Murloc', file => file, get_name), [files[1], files[2], files[0]]);
	assert.deepEqual(search(files, 'creature\\murloc costume', file => file, get_name), [files[2]]);
	assert.deepEqual(search(files, '', file => file), files);
	assert.deepEqual(search(files, 'dragon', file => file), []);
});

test('whole words can come first, even if nothing is between them', () => {
	const files = ['spells/flamestrike', 'spells/trikebat', 'creature/goblintrike/engine', 'doodad/goblintrike_idle', 'doodad/trikes', 'vehicles/trike_idle', 'trike/idle'];
	const words = ['goblin', 'flame', 'flames', 'strike', 'idle', 'engine'].flatMap(word => Array(5).fill(word));

	const get_name = file => file.slice(file.lastIndexOf('/') + 1);
	const run = (query, texts) => search(files, query, file => file, get_name, create_word_rank(texts));

	const [strike, bat, engine, goblin, trikes, vehicle, folder] = files;
	assert.deepEqual(run('trike', [...files, ...words]), [vehicle, folder, trikes, goblin, engine, bat, strike]);
	assert.deepEqual(run('trike idle', [...files, ...words]), [vehicle, folder, goblin]);
	assert.deepEqual(run('trike_i', [...files, ...words]), [vehicle, goblin]);

	// it is not known what else is a word.
	assert.deepEqual(run('trike', []).slice(0, 2), [vehicle, folder]);
	assert.deepEqual(run('nothing', files), []);
});

test('the part that names have in common starts with a word', () => {
	const sounds = ['creature/goblintrike/veh_goblintrike_idle', 'creature/goblin', 'mimiron_head/mount_01', 'mountain/lighthousemount', 'a'];

	assert.equal(find_common_part('GoblinTrikeMount', sounds), 'goblintrike');
	assert.equal(find_common_part('viciousgoblintrike02', sounds), 'goblintrike');
	assert.equal(find_common_part('mimironhead', sounds), 'mimiron_head');
	assert.equal(find_common_part('mimiron-headmount', sounds), 'mimiron_head');

	// these have too little in common, or only the end of a word.
	assert.equal(find_common_part('trikebakermount', sounds), undefined);
	assert.equal(find_common_part('goblinwithaverylongname', sounds), undefined);
	assert.equal(find_common_part('housemount', sounds), undefined);
	assert.equal(find_common_part('', sounds), undefined);
});

test('similar names are suggested for typos', () => {
	const tables = ['Map', 'UiMap', 'CreatureDisplayInfo', 'CreatureModelData'];

	assert.equal(suggest(tables, 'Mapp')[0], 'Map');
	assert.equal(suggest(tables, 'creature_display_info')[0], 'CreatureDisplayInfo');
	assert.deepEqual(suggest(tables, 'SpellName'), []);
	assert.deepEqual(suggest(tables, ''), []);
});

test('pages include the total', () => {
	assert.deepEqual(get_page([1, 2, 3, 4], { limit: 2, offset: 1 }, value => value * 10), { total: 4, items: [20, 30] });
	assert.deepEqual(get_page([1, 2], { limit: 5, offset: 9 }), { total: 2, items: [] });
});

test('text of the game has no formatting or prices', () => {
	const vendor = '|cFFFFD200Vendor: |rUnger Statforth|n|cFFFFD200Zone: |rWetlands|n|cFFFFD200Cost: |r1|TINTERFACE\\MONEYFRAME\\UI-GOLDICON.BLP:0|t';
	assert.equal(get_plain_text(vendor), 'Vendor: Unger Statforth\nZone: Wetlands');
	assert.equal(get_plain_text('|cnNORMAL_FONT_COLOR:Quest: |r|Hquest:1|h[A Quest]|h|n'), 'Quest: [A Quest]');
	assert.equal(get_plain_text(''), '');
	assert.equal(get_plain_text(undefined), '');
});

test('floats have as few digits as needed', () => {
	for (const value of [0.3, 0.65, -9.332298, 1e10, 0, 16777216])
		assert.equal(format_float(Math.fround(value)), value);

	const precise = Math.fround(Math.PI);
	assert.equal(Math.fround(format_float(precise)), precise);
	assert.equal(format_float(Infinity), Infinity);
});
