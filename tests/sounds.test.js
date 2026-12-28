/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { start, require_source } = require('./headless');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wow_export_test_'));
const core = start(directory);

after(() => fs.rmSync(directory, { recursive: true, force: true }));

const BufferWrapper = require_source('buffer');
const { get_audio_info } = require_source('audio-info');
const { measure_loudness } = require_source('audio-loudness');
const { get_spectrum, get_peaks } = require_source('audio-spectrum');
const { get_color, get_time_labels } = require_source('api/sound-pictures');
const { share_room } = require_source('api/sounds');
const { get_export_name } = require_source('ui/sound-exporter');
const { MapBuilding, get_terrain_height } = require_source('3D/MapGround');

const create_ogg_page = (samples, contents) => {
	const header = Buffer.alloc(27);
	header.write('OggS');
	header.writeBigInt64LE(BigInt(samples), 6);
	return Buffer.concat([header, contents]);
};

const create_ogg = (...pages) => {
	const info = Buffer.alloc(30);
	info.write('\x01vorbis', 'latin1');
	info[11] = 2;
	info.writeUInt32LE(48000, 12);
	return Buffer.concat([create_ogg_page(0, info), ...pages.map(samples => create_ogg_page(samples, Buffer.alloc(100, 1)))]);
};

// MPEG 1, 128 kbit/s, 44100 Hz and stereo, which has 1152 samples in 417 bytes.
const create_mp3 = (frames, first = '') => Buffer.concat(Array.from({ length: frames }, (_, index) => {
	const frame = Buffer.alloc(417);
	frame.set([0xFF, 0xFB, 0x90, 0x00]);

	if (index === 0)
		frame.write(first, 36, 'latin1');

	return frame;
}));

test('the length of sounds is read from their headers', () => {
	assert.deepEqual(get_audio_info(create_ogg(24000, 72000)), { format: 'OGG', seconds: 1.5, channels: 2, sample_rate: 48000 });

	// nothing ends on the last page, so it has no length.
	assert.equal(get_audio_info(create_ogg(24000, -1)).seconds, 0.5);

	const mp3 = { format: 'MP3', seconds: 10 * 1152 / 44100, channels: 2, sample_rate: 44100 };
	assert.deepEqual(get_audio_info(create_mp3(10)), mp3);

	// a tag of 300 bytes, whose size has seven bits in each byte, which is followed by empty space.
	const tag = Buffer.alloc(10 + 300 + 50);
	tag.write('ID3');
	tag.set([2, 44], 8);
	assert.deepEqual(get_audio_info(Buffer.concat([tag, create_mp3(10)])), mp3);

	// how many frames there are is known, no matter how large they are.
	assert.equal(get_audio_info(create_mp3(3, 'Xing\0\0\0\x01\0\0\x03\xE8')).seconds, 1000 * 1152 / 44100);

	for (const data of ['', 'OggS', 'MD21 is a model', '\xFF\xFB\x90'])
		assert.equal(get_audio_info(Buffer.from(data, 'latin1')), undefined);
});

test('sounds without a known name get the extension of what is in them', () => {
	const mp3 = new BufferWrapper(create_mp3(2)), ogg = new BufferWrapper(create_ogg(1)), other = new BufferWrapper(Buffer.from('MD21'));

	assert.equal(get_export_name('unknown/1.unk_sound', 1, mp3), 'unknown/1.mp3');
	assert.equal(get_export_name('unknown/1.unk_sound', 1, ogg), 'unknown/1.ogg');
	assert.equal(get_export_name('unknown/1.unk_sound', 1, other), 'unknown/1.unk_sound');
	assert.equal(get_export_name('sound/music/Test.MP3', 2), 'sound/music/Test.MP3');

	core.view.config.exportNamedFiles = false;
	assert.equal(get_export_name('sound/music/test.mp3', 2), 'sound/music/2.mp3');
	assert.equal(get_export_name('test.ogg', undefined), 'test.ogg');
	core.view.config.exportNamedFiles = true;
});

test('the start of a file is compared byte by byte', () => {
	const data = new BufferWrapper(Buffer.from([0xFF, 0xF3, 0x40]));
	assert.equal(data.startsWith('\xFF\xF3'), true);
	assert.equal(data.startsWith(['ID3', '\xFF\xFB', '\xFF\xF3']), true);
	assert.equal(data.startsWith(['ID3', '\xFF\xFB']), false);
	assert.equal(data.startsWith('longer than the file'), false);
});

test('the height of terrain is that of its triangles', () => {
	const chunk = { position: [100, 200, 10], flags: 0, holesLowRes: 0, vertices: new Array(145).fill(0) };
	const size = require_source('constants').GAME.TILE_SIZE / 16 / 8;
	const get_height = (south, east) => get_terrain_height(chunk, [100 - south * size, 200 - east * size]);

	// the square in row 1 and column 2 has 4 in the middle, and 8 in its north-eastern corner.
	chunk.vertices[1 * 17 + 9 + 2] = 4;
	chunk.vertices[1 * 17 + 3] = 8;

	const heights = [[1.5, 2.5, 14], [1, 3, 18], [2, 2, 10], [1.25, 2.75, 16], [1.5, 2.25, 12], [1.75, 2.5, 12], [1.25, 2.5, 14], [1, 2.5, 14], [1.5, 3, 14], [4.3, 5.1, 10], [0, 0, 10], [8, 8, 10]];
	for (const [south, east, height] of heights)
		assert.ok(Math.abs(get_height(south, east) - height) < 1e-4, south + ', ' + east + ': ' + get_height(south, east));

	// each bit is for four squares, unless there are detailed holes.
	chunk.holesLowRes = 1 << 1;
	assert.deepEqual([get_height(1.5, 2.5), get_height(0.5, 3.5), get_height(2.5, 2.5), get_height(1.5, 4.5)], [undefined, undefined, 10, 10]);

	Object.assign(chunk, { flags: 0x10000, holesHighRes: [0, 1 << 2, 0, 0, 0, 0, 0, 0] });
	assert.deepEqual([get_height(1.5, 2.5), get_height(0.5, 3.5) === undefined], [undefined, false]);
});

test('positions are in the room of a building whose floor is below them', async () => {
	const { get_placement_matrix } = require_source('3D/Transforms');

	// two floors of 10 by 20, with a height of 0 and 5, and a balcony next to the upper one.
	const create_group = (min, max, height) => ({
		info: { boundingBox1: [min[0], min[1], height - 0.1], boundingBox2: [max[0], max[1], height + 4] },
		vertices: [[min[0], min[1]], [max[0], min[1]], [max[0], max[1]], [min[0], max[1]]].flatMap(([x, y]) => [x, height, -y]),
		indices: [0, 1, 2, 0, 2, 3]
	});

	const groups = [create_group([0, 0], [10, 20], 0), create_group([0, 0], [10, 20], 5), create_group([10, 0], [15, 20], 5)];
	const wmo = { groupInfo: groups.map(({ info }) => info), getGroup: async index => groups[index] };

	for (const { rotation, scale } of [{ rotation: [0, 0, 0], scale: 1024 }, { rotation: [0, 130, 0], scale: 2048 }, { rotation: [10, -50, 5], scale: 512 }]) {
		const placement = { position: [17000, 30, 16000], rotation, scale };
		const building = new MapBuilding(placement, wmo);
		const matrix = get_placement_matrix(placement.position, rotation, scale);

		// what is up in the building is not quite up on the map if it is tilted.
		const get_position = (x, y, height) => {
			const [west, up, north] = [0, 1, 2].map(row => matrix[row] * x + matrix[4 + row] * height - matrix[8 + row] * y + matrix[12 + row]);
			return [north, west, up];
		};

		for (const [x, y, height, group] of [[2, 3, 0, 0], [9, 19, 0, 0], [2, 3, 5, 1], [12, 19, 5, 2]]) {
			const position = get_position(x, y, height);
			const floor = await building.find_floor(position);
			assert.equal(floor.group, group);
			assert.ok(Math.abs(floor.height - position[2]) < 0.01);

			// those of the terrain can be slightly too low.
			position[2] -= 0.5;
			assert.equal((await building.find_floor(position)).group, group);
			assert.ok(building.get_groups_around(position, 1).includes(group));
		}

		assert.equal(await building.find_floor(get_position(-3, 3, 2)), undefined);
		assert.equal(await building.find_floor(get_position(12, 3, -8)), undefined);

		// this is 4 next to the lower floor, or 5 below the balcony.
		const outside = get_position(14, 10, 0);
		assert.deepEqual(building.get_groups_around(outside, 3.9 * scale / 1024), []);
		assert.deepEqual(building.get_groups_around(outside, 4.1 * scale / 1024), [0]);
		assert.deepEqual(building.get_groups_around(outside, 20), [0, 1, 2]);
	}

	// everything above and below counts if the height is not known.
	const building = new MapBuilding({ position: [17000, 30, 16000], rotation: [0, 0, 0], scale: 1024 }, wmo);
	assert.deepEqual(building.get_groups_around([51200 / 3 - 16000, 51200 / 3 - 17000], 0.1), [0, 1]);
});

/**
 * Create a tone of 1 kHz.
 * @param {number} sample_rate
 * @param {Array<[number, number]>} parts - Level in dBFS and seconds of each
 */
const create_tone = (sample_rate, parts) => {
	const ends = parts.map((_, index) => Math.round(parts.slice(0, index + 1).reduce((sum, [, seconds]) => sum + seconds, 0) * sample_rate));
	const samples = new Float32Array(ends.at(-1));

	for (const [index, [level]] of parts.entries()) {
		for (let i = ends[index - 1] ?? 0; i < ends[index]; i++)
			samples[i] = 10 ** (level / 20) * Math.sin(2 * Math.PI * 1000 * i / sample_rate);
	}

	return samples;
};

const assert_close = (value, expected, tolerance) => assert.ok(Math.abs(value - expected) <= tolerance, value + ' is not close to ' + expected);

test('loudness is the same as in other software', () => {
	// these are the ones that the EBU publishes for this (Tech 3341), which allows a difference of 0.1.
	const signals = [
		[-23, [[-23, 20]]],
		[-33, [[-33, 20]]],
		[-23, [[-36, 10], [-23, 60], [-36, 10]]],
		[-23, [[-72, 10], [-36, 10], [-23, 60], [-36, 10], [-72, 10]]],
		[-23, [[-26, 20], [-20, 20.1], [-26, 20]]]
	];

	for (const sample_rate of [22050, 48000]) {
		for (const [expected, parts] of signals) {
			const tone = create_tone(sample_rate, parts);
			const { loudness, loudest, peak } = measure_loudness([tone, tone], sample_rate);
			const highest = Math.max(...parts.map(([level]) => level));
			assert_close(loudness, expected, 0.1);
			assert_close(loudest, highest, 0.1);
			assert_close(peak, highest, 0.1);
		}
	}

	// half of the channels are half of the power.
	assert_close(measure_loudness([create_tone(48000, [[-23, 2]])], 48000).loudness, -26, 0.1);
});

test('short sounds are measured with the silence around them', () => {
	const long = measure_loudness([create_tone(44100, [[-6, 1]])], 44100);
	const short = measure_loudness([create_tone(44100, [[-100, 0.1], [-6, 0.1], [-100, 0.05]])], 44100);

	// a quarter of the 0.4 seconds that a block has.
	assert_close(short.loudness, long.loudness - 6, 0.2);
	assert.equal(short.loudness, short.loudest);
	assert_close(short.silence.start, 0.1, 0.001);
	assert_close(short.silence.end, 0.05, 0.001);

	assert.equal(measure_loudness([create_tone(44100, [[-70, 1]])], 44100), undefined);
	assert.equal(measure_loudness([new Float32Array(0)], 44100), undefined);
});

test('pitches are where they are in a sound', () => {
	const options = { columns: 20, rows: 60, lowest: 40, highest: 16000 };

	for (const sample_rate of [22050, 44100, 48000]) {
		// 80 Hz for a second, and then 5 kHz with a tenth of its level for another one.
		const samples = Float32Array.from({ length: 2 * sample_rate }, (_, i) => i < sample_rate ? Math.sin(2 * Math.PI * 80 * i / sample_rate) : 0.1 * Math.sin(2 * Math.PI * 5000 * i / sample_rate));
		const levels = get_spectrum([samples], sample_rate, options);
		const get_loudest = (column) => {
			const rows = Array.from({ length: options.rows }, (_, row) => levels[row * options.columns + column]);
			const level = Math.max(...rows);
			return { level, frequency: 40 * 400 ** (1 - (rows.indexOf(level) + 0.5) / options.rows) };
		};

		for (const [column, expected, level] of [[4, 80, 0], [15, 5000, -20]]) {
			const loudest = get_loudest(column);
			assert_close(loudest.frequency / expected, 1, 0.15);
			assert_close(loudest.level, level, 1.5);
		}

		// this is higher than what files with this rate can have.
		assert.equal(levels[0] === -Infinity, sample_rate === 22050);
	}

	// channels count the same, no matter if there is one or two.
	const tone = create_tone(48000, [[-6, 1]]);
	const get_level = channels => Math.max(...get_spectrum(channels, 48000, options));
	assert_close(get_level([tone]), -6, 1);
	assert_close(get_level([tone, tone]), get_level([tone]), 0.001);
	assert_close(get_level([tone, new Float32Array(tone.length)]), get_level([tone]) - 3, 0.1);
	assert_close(get_level([new Float32Array(tone.length), tone]), get_level([tone]) - 3, 0.1);

	assert.ok(get_spectrum([new Float32Array(0)], 48000, options).every(level => level === -Infinity));
	assert.ok(get_spectrum([new Float32Array(1000)], 48000, options).every(level => level === -Infinity));
});

test('volume is that of the highest sample at each time', () => {
	const round = values => [...values].map(value => Math.round(value * 100) / 100);
	assert.deepEqual(round(get_peaks([Float32Array.of(0.1, -0.5, 0.2, 0.3), Float32Array.of(0, 0, -0.9, 0)], 2)), [0.5, 0.9]);

	// very short ones have less samples than there is room for.
	assert.deepEqual(round(get_peaks([Float32Array.of(0.1, 0.2)], 4)), [0.1, 0.1, 0.2, 0.2]);
	assert.deepEqual(round(get_peaks([new Float32Array(0)], 2)), [0, 0]);
});

test('pictures of sounds have times and colors that can be told apart', () => {
	const get_texts = (seconds, width = 320) => get_time_labels(seconds, width).map(({ text }) => text);
	assert.deepEqual(get_texts(0.35), ['0 s', '0.1 s', '0.2 s', '0.3 s']);
	assert.deepEqual(get_texts(21), ['0 s', '5 s', '10 s', '15 s', '20 s']);
	assert.deepEqual(get_texts(200), ['0 s', '1:00', '2:00', '3:00']);
	assert.deepEqual(get_time_labels(2, 200).map(({ position }) => position), [0, 100, 200]);

	for (const seconds of [0.02, 0.35, 7, 59, 61, 400, 3000]) {
		const labels = get_time_labels(seconds, 320);
		assert.ok(labels.length >= 2 && labels.length <= 6, seconds + ' seconds have ' + labels.length);
	}

	const get_brightness = level => get_color(level).reduce((sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i], 0);
	for (let level = 0; level < 1; level += 0.05)
		assert.ok(get_brightness(level + 0.05) > get_brightness(level));

	assert.deepEqual(get_color(-Infinity), get_color(0));
	assert.deepEqual(get_color(2), get_color(1));
});

test('each sound has at least one of its files in a picture', () => {
	assert.deepEqual(share_room([1, 3], 16), [1, 3]);
	assert.deepEqual(share_room([20, 1, 20], 16), [8, 1, 7]);
	assert.deepEqual(share_room(Array(16).fill(5), 16), Array(16).fill(1));
});
