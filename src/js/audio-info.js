/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const MPEG_VERSIONS = { 0: 2.5, 2: 2, 3: 1 };
const SAMPLE_RATES = { 1: [44100, 48000, 32000], 2: [22050, 24000, 16000], 2.5: [11025, 12000, 8000] };

// kilobits per second of layer 3, by the bits in the header.
const BIT_RATES = {
	1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
	2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
};

const OGG_PAGE = 'OggS';
const OGG_HEADER_SIZE = 27;

/**
 * @typedef {object} AudioInfo
 * @property {'OGG'|'MP3'} format
 * @property {number} seconds
 * @property {number} channels
 * @property {number} sample_rate
 */

/**
 * @param {Buffer} data
 * @returns {AudioInfo|undefined}
 */
const read_ogg = (data) => {
	const vorbis = data.subarray(0, 256).indexOf('\x01vorbis', 0, 'latin1');
	if (vorbis === -1)
		return undefined;

	const channels = data[vorbis + 11];
	const sample_rate = data.readUInt32LE(vorbis + 12);

	// each page has how many samples there are until its end, or -1 if nothing ends on it.
	for (let page = data.lastIndexOf(OGG_PAGE); page !== -1; page = page > 0 ? data.lastIndexOf(OGG_PAGE, page - 1) : -1) {
		const samples = page + OGG_HEADER_SIZE <= data.length ? data.readBigInt64LE(page + 6) : -1n;
		if (samples >= 0n)
			return { format: 'OGG', seconds: Number(samples) / sample_rate, channels, sample_rate };
	}
};

/**
 * Read the header of a frame, which all have the same length in samples.
 * @param {Buffer} data
 * @param {number} offset
 * @returns {{ version: number, sample_rate: number, bit_rate: number, channels: number, samples: number, size: number }|undefined}
 */
const read_mp3_frame = (data, offset) => {
	if (offset + 4 > data.length || data[offset] !== 0xFF || (data[offset + 1] & 0xE0) !== 0xE0)
		return undefined;

	const version = MPEG_VERSIONS[data[offset + 1] >> 3 & 3];
	const is_layer_3 = (data[offset + 1] >> 1 & 3) === 1;
	const bit_rate = BIT_RATES[version === 1 ? 1 : 2][data[offset + 2] >> 4] * 1000;
	const sample_rate = SAMPLE_RATES[version]?.[data[offset + 2] >> 2 & 3];
	if (!is_layer_3 || !bit_rate || !sample_rate)
		return undefined;

	const samples = version === 1 ? 1152 : 576;
	const padding = data[offset + 2] >> 1 & 1;
	return { version, sample_rate, bit_rate, channels: data[offset + 3] >> 6 === 3 ? 1 : 2, samples, size: Math.floor(samples / 8 * bit_rate / sample_rate) + padding };
};

/**
 * @param {Buffer} data
 * @returns {AudioInfo|undefined}
 */
const read_mp3 = (data) => {
	let offset = 0;
	if (data.toString('latin1', 0, 3) === 'ID3')
		offset = 10 + data.subarray(6, 10).reduce((size, byte) => size << 7 | byte & 0x7F, 0);

	// tags can be followed by some empty space. What looks like a frame has to be followed by another.
	let frame;
	for (; offset + 4 <= data.length; offset++) {
		frame = read_mp3_frame(data, offset);
		if (frame && (offset + frame.size >= data.length || read_mp3_frame(data, offset + frame.size)))
			break;

		frame = undefined;
	}

	if (frame === undefined)
		return undefined;

	const { version, sample_rate, channels, samples } = frame;
	const get_info = frames => ({ format: 'MP3', seconds: frames * samples / sample_rate, channels, sample_rate });

	// the first frame can have the number of all others instead of sound.
	const side_info = version === 1 ? (channels === 1 ? 17 : 32) : (channels === 1 ? 9 : 17);
	const xing = offset + 4 + side_info;
	if (xing + 12 <= data.length && ['Xing', 'Info'].includes(data.toString('latin1', xing, xing + 4)) && data.readUInt32BE(xing + 4) & 1)
		return get_info(data.readUInt32BE(xing + 8));

	let frames = 0;
	for (let next = frame; next !== undefined; next = read_mp3_frame(data, offset)) {
		frames++;
		offset += next.size;
	}

	return get_info(frames);
};

/**
 * Get the length of a sound, and how it is stored, without decoding it.
 * @param {Buffer} data - Contents of an OGG or MP3 file
 * @returns {AudioInfo|undefined} undefined if it is neither of them
 */
const get_audio_info = (data) => {
	return data.toString('latin1', 0, 4) === OGG_PAGE ? read_ogg(data) : read_mp3(data);
};

module.exports = { get_audio_info };
