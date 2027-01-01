/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { require_source } = require('./headless');

const FileTree = require_source('ui/file-tree');
const { get_terms, filter_list } = require_source('ui/list-filter');

const ACADEMY = 'world/wmo/expansion09/dragon/10dg_dragon_academy.wmo [4322744]';
const FARM = 'world/wmo/azeroth/buildings/human_farm/farm.wmo [106998]';
const BARN = 'world/wmo/azeroth/buildings/barn.wmo [106999]';
const MURLOC = 'creature/murloc2/murloc2.m2 [126025]';
const UNKNOWN = '12345.m2';

test('lists are searched for several words in any order', () => {
	const files = [ACADEMY, FARM, BARN, MURLOC];
	const search = (text, is_regex = false) => filter_list(files, text, is_regex);

	assert.deepEqual(search('dragon,expansion09,academy'), [ACADEMY]);
	assert.deepEqual(search(' Academy  dragon '), [ACADEMY]);
	assert.deepEqual(search('buildings wmo'), [FARM, BARN]);
	assert.deepEqual(search('[126025]'), [MURLOC]);
	assert.deepEqual(search('farm murloc'), []);

	// this is everything, and not a copy of it
	for (const text of ['', ' , ', '"'])
		assert.equal(search(text), files);

	assert.deepEqual(get_terms('"Lord of" the, rings'), ['lord of', 'the', 'rings']);
	assert.deepEqual(get_terms('the "lord o'), ['the', 'lord o']);
	assert.deepEqual(filter_list(['Staff of the Lord', 'Lord of the Staff'], '"lord of" staff', false), ['Lord of the Staff']);

	assert.deepEqual(search('murloc\\d|barn', true), [BARN, MURLOC]);
	assert.equal(search('(', true), files);
	assert.deepEqual(filter_list([{ name: 'Axe' }, { name: 'Sword' }], 'axe', false, item => item.name), [{ name: 'Axe' }]);
});

test('files are shown in their folders', () => {
	const tree = new FileTree([UNKNOWN, ACADEMY, FARM, MURLOC, BARN]);
	const get_rows = (...open) => tree.get_rows(path => open.includes(path)).map(({ name, depth, folder }) => '  '.repeat(depth) + name + (folder ? ' ' + folder.items.length : ''));

	assert.deepEqual(get_rows(), ['creature 1', 'world 3', UNKNOWN]);

	// folders are only visible if all which they are in are open
	assert.deepEqual(get_rows('world/wmo/'), ['creature 1', 'world 3', UNKNOWN]);
	assert.deepEqual(get_rows('creature/', 'world/', 'world/wmo/'), ['creature 1', '  murloc2 1', 'world 3', '  wmo 3', '    azeroth 2', '    expansion09 1', UNKNOWN]);

	// files are after the folders next to them, and have their whole entry of the list
	const buildings = ['world/', 'world/wmo/', 'world/wmo/azeroth/', 'world/wmo/azeroth/buildings/'];
	assert.deepEqual(get_rows(...buildings).slice(5, 7), ['        human_farm 1', '        barn.wmo [106999]']);
	assert.deepEqual(tree.get_rows(() => true).filter(({ folder }) => folder === undefined).map(({ item }) => item), [MURLOC, FARM, BARN, ACADEMY, UNKNOWN]);

	assert.deepEqual(new FileTree([]).get_rows(() => true), []);
	assert.deepEqual(new FileTree(['Interface\\Icons\\a.blp']).get_rows(() => true).map(({ name }) => name), ['Interface', 'Icons', 'a.blp']);
});
