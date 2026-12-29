/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ROOT, require_source, start } = require('./headless');

const { SHOULDER_SLOT_L, SHOULDER_SLOT_R } = require_source('wow/EquipmentSlots');
const { create_shuffle, create_random, create_seed } = require_source('wow/seeded-random');
const { ALL_CLASSES, get_class_mask, get_allowed_classes, allows_race } = require_source('wow/player-masks');

let core;
let directory;

before(() => {
	directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wow_export_test_'));
	core = start(directory);
});

after(() => fs.rmSync(directory, { recursive: true, force: true }));

test('a seed always gives the same order, also once there is more to choose from', () => {
	const items = Array.from({ length: 50 }, (_, id) => ({ id }));
	const order = create_shuffle(5)('hair', items);

	assert.deepEqual(create_shuffle(5)('hair', items.toReversed()), order);
	assert.notDeepEqual(create_shuffle(6)('hair', items), order);
	assert.notDeepEqual(create_shuffle(5)('beard', items), order);
	assert.deepEqual(create_shuffle(5)('hair', [...items, { id: 50 }, { id: 51 }]).filter(({ id }) => id < 50), order);
	assert.deepEqual(new Set(order), new Set(items));

	// everything is chosen about as often.
	const counts = new Map();
	for (let seed = 0; seed < 5000; seed++) {
		const [{ id }] = create_shuffle(seed)('hair', items);
		counts.set(id, (counts.get(id) ?? 0) + 1);
	}

	assert.ok(items.every(({ id }) => counts.get(id) > 50 && counts.get(id) < 150));
});

test('random numbers and seeds are in their range', () => {
	const values = Array.from({ length: 1000 }, (_, i) => create_random(3)(i));
	assert.ok(values.every(value => value >= 0 && value < 1));
	assert.ok(new Set(values).size > 990);
	assert.equal(create_random(3)('slot'), create_random(3)('slot'));

	const seeds = Array.from({ length: 1000 }, create_seed);
	assert.ok(seeds.every(seed => Number.isInteger(seed) && seed > 0 && seed < 1000000));
});

test('races and classes are found in the masks of the game', () => {
	assert.equal(get_class_mask(1), 1);
	assert.equal(get_allowed_classes(0), ALL_CLASSES);
	assert.equal(get_allowed_classes(-1), ALL_CLASSES);
	assert.equal(get_allowed_classes(get_class_mask(12)), 0x800);

	assert.ok(allows_race(0, 3) && allows_race(-1, 3) && allows_race(-1n, 3) && allows_race([-1, -1], 40) && allows_race([0, 0], -1));
	assert.ok(allows_race(0b1000, 3) && !allows_race(0b1000, 2) && !allows_race(0b1000, -1));
	assert.ok(allows_race([0, 0b10], 33) && !allows_race([0, 0b10], 1) && !allows_race([0b10], 33));
	assert.ok(allows_race([1 << 31, 0], 31));
});

test('saved characters are read, also those of earlier versions', async () => {
	const saved_characters = require_source('ui/saved-characters');
	core.view.config.characterExportPath = path.join(directory, 'characters');
	assert.deepEqual(await saved_characters.list(), []);

	const save = (name, data) => fs.writeFileSync(path.join(directory, 'characters', name), JSON.stringify(data));
	fs.mkdirSync(path.join(directory, 'characters'));
	save('Old One-12345.json', { race_id: 1, model_id: 2, equipment: { [SHOULDER_SLOT_L]: 10 }, equipment_skins: { [SHOULDER_SLOT_L]: 1 } });
	save('New-One-00001.json', { version: 2, race_id: 1, model_id: 2, choices: [{ optionID: 1, choiceID: 2 }], equipment: { [SHOULDER_SLOT_L]: 10 } });
	save('something.json', {});
	fs.writeFileSync(path.join(directory, 'characters', 'Old One-12345.png'), '');

	assert.deepEqual((await saved_characters.list()).sort((a, b) => a.id - b.id), [
		{ name: 'New-One', id: '00001', file_name: 'New-One-00001.json' },
		{ name: 'Old One', id: '12345', file_name: 'Old One-12345.json' }
	]);

	// both shoulders used to be a single slot.
	const old = await saved_characters.read('Old One-12345.json');
	assert.deepEqual([old.equipment, old.equipment_skins, old.choices], [{ [SHOULDER_SLOT_L]: 10, [SHOULDER_SLOT_R]: 10 }, { [SHOULDER_SLOT_L]: 1, [SHOULDER_SLOT_R]: 1 }, []]);

	const latest = await saved_characters.read('New-One-00001.json');
	assert.deepEqual([latest.equipment, latest.equipment_skins, latest.choices.length], [{ [SHOULDER_SLOT_L]: 10 }, {}, 1]);
});

test('characters of Wowhead have each item in its slot', () => {
	const { wowhead_parse } = require_source('wowhead');
	const character = wowhead_parse('https://www.wowhead.com/fr/dressing-room#fz80z0zg89c8a8I8s8m8q848b8zc8fh8M2S8d8zh8fu8M218sc8zya8MEt8wUK8fG8M3k8k58zdN8zYw8dAG8Mx2808MDN8hzg8MDw8hzk8MDi8hza8MDh8hzr8MDG8hzA8MDI8hzn8MDA8hzl8MDL8hzD8MDp8hzK8MDT8hzS8MDj8hzY8MDy8hz187XcFf808cFw808Rub808cFa87cEaP87cuNA808N2O808cFi808cFr808zaP587MGK87o');

	assert.deepEqual([character.race, character.gender, character.class, character.level], [1, 0, 1, 90]);
	assert.deepEqual(character.customizations.slice(0, 5), [21, 4, 56, 61, 9907]);
	assert.equal(character.customizations.length, 24);

	// there is no shirt, and nothing on the wrists.
	assert.deepEqual(character.equipment, { 1: 12427, 3: 12428, 15: 28026, 5: 12422, 19: 118365, 10: 65215, 6: 77184, 7: 12429, 8: 12426, 16: 231419, 17: 1203 });
	assert.throws(() => wowhead_parse('https://www.wowhead.com/dressing-room'), /invalid wowhead url/);
});

test('items are equipped where they were chosen for, if they fit', (t) => {
	const DBItems = require_source('db/caches/DBItems');
	const { equip_item } = require_source('wow/equip-item');

	const slots = { 1: [16, 17], 2: [17], 3: [SHOULDER_SLOT_L, SHOULDER_SLOT_R], 4: [] };
	t.mock.method(DBItems, 'getItemSlots', id => slots[id]);
	core.view.chrEquippedItemSkins = {};

	const equip = (id, pending_slot, equipped = {}) => {
		core.view.chrEquippedItems = equipped;
		return equip_item({ view: core.view, setToast: () => {} }, { id, name: 'Item' }, pending_slot) && core.view.chrEquippedItems;
	};

	assert.deepEqual([equip(1, null), equip(1, 16), equip(1, 17, { 16: 1 }), equip(1, 5)], [{ 16: 1 }, { 16: 1 }, { 16: 1, 17: 1 }, { 16: 1 }]);
	assert.deepEqual([equip(2, null), equip(2, 16)], [{ 17: 2 }, { 17: 2 }]);

	// both shoulders, unless there is already something on the other one.
	assert.deepEqual(equip(3, null), { [SHOULDER_SLOT_L]: 3, [SHOULDER_SLOT_R]: 3 });
	assert.deepEqual(equip(3, SHOULDER_SLOT_R, { [SHOULDER_SLOT_L]: 9 }), { [SHOULDER_SLOT_L]: 9, [SHOULDER_SLOT_R]: 3 });
	assert.equal(equip(4, null), false);
});

test('parameters of characters are checked', () => {
	const { validate } = require_source('api/params');
	const { params } = require_source('api').operations.export_characters;
	const check = character => validate(params, { characters: [character], format: 'GLB' }).characters[0];

	assert.deepEqual(check({}), {});
	assert.deepEqual(check({ race: 'Human', sex: 'FEMALE', equipment: [19019, 'set:901', { item: 'Ashkandi', slot: 'off-hand' }] }), {
		race: 'Human', sex: 'female', equipment: [19019, 'set:901', { item: 'Ashkandi', slot: 'Off-hand' }]
	});

	for (const character of [{ equipment: [{ slot: 'Head' }] }, { equipment: [{ item: 1, slot: 'Neck' }] }, { customization: [{ option: 'Face' }] }, { seed: -1 }, { gender: 'male' }])
		assert.throws(() => check(character), { code: 'INVALID' }, JSON.stringify(character));
});

test('races without own models of an item use those of the race that the game does', async () => {
	const NO_FALLBACK = { MaleModelFallbackRaceID: 0, MaleModelFallbackSex: 0, FemaleModelFallbackRaceID: 0, FemaleModelFallbackSex: 0 };
	const models = [[100, 1, 0], [101, 1, 1], [102, 2, 0], [103, 2, 1], [104, 3, 2]];
	const races = [[1, {}], [2, {}], [3, {}], [4, { MaleModelFallbackRaceID: 5, FemaleModelFallbackRaceID: 5, FemaleModelFallbackSex: 1 }], [5, { MaleModelFallbackRaceID: 2, FemaleModelFallbackRaceID: 2 }], [6, { MaleModelFallbackRaceID: 6 }]];

	const get_table = rows => ({ getAllRows: async () => new Map(rows) });
	require.cache[path.join(ROOT, 'src', 'js', 'casc', 'db2.js')] = { exports: {
		ComponentModelFileData: get_table([...models, [105, 0, 2]].map(([id, RaceID, GenderIndex]) => [id, { RaceID, GenderIndex, ClassID: 0, PositionIndex: id % 2 }])),
		ChrRaces: get_table(races.map(([id, row]) => [id, { ...NO_FALLBACK, ...row }]))
	} };

	const table = path.join(ROOT, 'src', 'js', 'db', 'caches', 'DBComponentModelFileData.js');
	delete require.cache[table];
	const { initialize, getModelForRaceGender: get_model, getModelsForRaceGenderByPosition: get_shoulders } = require(table);
	await initialize();

	const ids = models.map(([id]) => id);
	assert.deepEqual([[1, 0], [1, 1], [3, 0], [3, 1]].map(([race, sex]) => get_model(ids, race, sex)), [100, 101, 104, 104]);

	// this can take several steps, and also change the sex.
	assert.deepEqual([get_model(ids, 4, 0), get_model(ids, 5, 1), get_model(ids, 4, 1)], [102, 102, 102]);

	// models which are only for other races do not fit.
	assert.equal(get_model(ids, 6, 0), null);
	assert.equal(get_model([...ids, 105], 6, 0), 105);
	assert.equal(get_model([...ids, 999], 6, 0), 999);
	assert.equal(get_model([100], 6, 0), 100);
	assert.equal(get_model([], 1, 0), null);
	assert.deepEqual(get_shoulders([102, 103, 100, 101], 1, 1), { left: null, right: 101 });
});
