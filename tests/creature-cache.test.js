/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// Names of creatures which the game received from the server. The caches are made up here, but have
// the format that the game uses for them.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { require_source, start } = require('./headless');
const { flags: LOCALE_FLAGS } = require_source('casc/locale-flags');
const { get_creatures } = require_source('casc/creature-cache');

let core;
let directory;

const u32 = (...values) => Buffer.from(new Uint32Array(values).buffer);
const get_text = text => text === '' ? Buffer.alloc(0) : Buffer.from(text + '\0');

const create_record = ({ names, title = '', displays = [], quest_items = [] }) => {
	const texts = Array.from({ length: 8 }, (_, i) => get_text(names[i] ?? ''));

	const sizes = [[get_text(title).length, 11], [0, 11], [0, 6], [1, 1], ...texts.map(text => [text.length, 11])];
	const bits = sizes.map(([value, count]) => value.toString(2).padStart(count, '0')).join('').padEnd(120, '0');

	return Buffer.concat([
		Buffer.from(bits.match(/.{8}/g).map(byte => parseInt(byte, 2))),
		...texts,
		Buffer.alloc(26, 7),
		u32(displays.length, 0),
		...displays.map(id => u32(id, 0, 0)),
		u32(0, 0, quest_items.length, 0),
		Buffer.alloc(32),
		get_text(title),
		u32(...quest_items)
	]);
};

const create_cache = (...records) => Buffer.concat([
	Buffer.from('BOMW'), u32(71619), Buffer.from('SUne'), u32(688, 4, 0),
	...records.flatMap(([id, data]) => [u32(id, data.length), data]),
	u32(0, 0)
]);

const write_cache = (product_dir, locale, data) => {
	const cache_dir = path.join(directory, product_dir, 'Cache', 'WDB', locale);
	fs.mkdirSync(cache_dir, { recursive: true });
	fs.writeFileSync(path.join(cache_dir, 'creaturecache.wdb'), data);
	return path.join(cache_dir, 'creaturecache.wdb');
};

const GUARD = create_record({ names: ['Stormwind Guard'], displays: [3167, 5446] });

before(() => core = start(os.tmpdir()));

beforeEach(() => {
	directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wowexport-creatures-'));

	for (const [product_dir, product] of [['_retail_', 'wow'], ['_forever_', 'wowf']]) {
		fs.mkdirSync(path.join(directory, product_dir));
		fs.writeFileSync(path.join(directory, product_dir, '.flavor.info'), 'Product Flavor!STRING:0\r\n' + product + '\r\n');
	}

	core.view.casc = { isRemote: false, dir: directory, build: { Product: 'wowf' }, locale: LOCALE_FLAGS.enUS };
});

const remove_directory = () => fs.rmSync(directory, { recursive: true, force: true });
after(remove_directory);

test('creatures have the name and looks that the server sent', async t => {
	t.after(remove_directory);

	write_cache('_retail_', 'enUS', create_cache([1, GUARD]));
	write_cache('_forever_', 'enUS', create_cache(
		[1423, GUARD],
		[1424, create_record({ names: ['Maître', 'Maîtresse'], title: 'Trainer', displays: [12], quest_items: [769, 770] })],
		[1425, create_record({ names: ['Nobody'] })]
	));

	assert.deepEqual([...await get_creatures()], [
		[1423, { name: 'Stormwind Guard', display_ids: [3167, 5446] }],
		[1424, { name: 'Maître', display_ids: [12] }],
		[1425, { name: 'Nobody', display_ids: [] }]
	]);
});

test('the cache is that of the selected language, or the latest one', async t => {
	t.after(remove_directory);

	const english = write_cache('_forever_', 'enUS', create_cache([1423, GUARD]));
	const german = write_cache('_forever_', 'deDE', create_cache([1423, create_record({ names: ['Wache von Sturmwind'], displays: [3167] })]));
	fs.utimesSync(english, 1000, 1000);
	fs.utimesSync(german, 2000, 2000);

	assert.equal((await get_creatures()).get(1423).name, 'Stormwind Guard');

	core.view.casc.locale = LOCALE_FLAGS.frFR;
	assert.equal((await get_creatures()).get(1423).name, 'Wache von Sturmwind');
});

test('creatures in another format are left out', async t => {
	t.after(remove_directory);

	const longer = Buffer.concat([GUARD, Buffer.alloc(4)]);
	const without_end = Buffer.from(GUARD);
	without_end[without_end.indexOf('Stormwind Guard') + 15] = 65;

	const many_displays = Buffer.from(GUARD);
	many_displays.writeUInt32LE(0xFFFFFFFF, 15 + 16 + 26);

	const others = [longer, without_end, many_displays, GUARD.subarray(0, -1), GUARD.subarray(0, 4), Buffer.alloc(200, 0xFF), Buffer.alloc(200)];
	const cache = create_cache(...others.map((data, i) => [i + 1, data]), [1423, GUARD]);
	write_cache('_forever_', 'enUS', cache);
	assert.deepEqual([...(await get_creatures()).keys()], [1423]);

	// the game is still writing to it.
	write_cache('_forever_', 'enUS', create_cache([1423, GUARD], [1424, GUARD]).subarray(0, -30));
	assert.deepEqual([...(await get_creatures()).keys()], [1423]);
});

test('there does not have to be a cache', async t => {
	t.after(remove_directory);

	assert.equal((await get_creatures()).size, 0);

	write_cache('_forever_', 'enUS', Buffer.from('something else which is long enough for a header'));
	assert.equal((await get_creatures()).size, 0);

	write_cache('_forever_', 'enUS', create_cache([1423, GUARD]));
	assert.equal((await get_creatures()).size, 1);

	core.view.casc = { isRemote: true };
	assert.equal((await get_creatures()).size, 0);
});
