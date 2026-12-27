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
const { get_export_name } = require_source('ui/sound-exporter');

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
