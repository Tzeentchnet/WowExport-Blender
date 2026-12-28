/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// Loudness is measured like for radio and streaming (ITU-R BS.1770), so that it can be compared with
// what other software shows. It is the average of overlapping blocks, without those that are quiet.
const STEPS_PER_SECOND = 10;
const STEPS_PER_BLOCK = 4;
const MIN_LOUDNESS = -70;
const MAX_BELOW_AVERAGE = 10;

// what nobody hears, which is -60 dB.
const SILENCE_LEVEL = 0.001;

const to_loudness = power => 10 * Math.log10(power) - 0.691;
const get_average = values => values.reduce((sum, value) => sum + value, 0) / values.length;

/**
 * Get the two filters for how ears hear different frequencies. The standard only has their
 * values for 48 kHz, which these are the origin of.
 * @param {number} sample_rate
 * @returns {number[][]} b0, b1, b2, a1 and a2 of each
 */
const get_filters = (sample_rate) => {
	const get_terms = (frequency, q) => {
		const k = Math.tan(Math.PI * frequency / sample_rate);
		return { k: k * k, kq: k / q, a0: 1 + k / q + k * k };
	};

	// more of what is above 1.5 kHz, as the head reflects it.
	const shelf = get_terms(1681.974450955533, 0.7071752369554196);
	const gain = 10 ** (3.999843853973347 / 20);
	const middle_gain = gain ** 0.4996667741545416;

	// less of what is below 100 Hz.
	const pass = get_terms(38.13547087602444, 0.5003270373238773);

	return [
		[
			(gain + middle_gain * shelf.kq + shelf.k) / shelf.a0,
			2 * (shelf.k - gain) / shelf.a0,
			(gain - middle_gain * shelf.kq + shelf.k) / shelf.a0,
			2 * (shelf.k - 1) / shelf.a0,
			(1 - shelf.kq + shelf.k) / shelf.a0
		],
		[1, -2, 1, 2 * (pass.k - 1) / pass.a0, (1 - pass.kq + pass.k) / pass.a0]
	];
};

/**
 * Add the power of each step of a channel, as it is heard.
 * @param {Float32Array} samples
 * @param {number[][]} filters
 * @param {number} step_size
 * @param {Float64Array} steps
 */
const add_power = (samples, [[b0, b1, b2, a1, a2], [, , , c1, c2]], step_size, steps) => {
	let x1 = 0, x2 = 0, y1 = 0, y2 = 0, z1 = 0, z2 = 0;

	for (let step = 0, i = 0; step < steps.length; step++) {
		const end = Math.min(i + step_size, samples.length);
		let sum = 0;

		for (; i < end; i++) {
			const x = samples[i];
			const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
			const z = y - 2 * y1 + y2 - c1 * z1 - c2 * z2;
			x2 = x1; x1 = x;
			y2 = y1; y1 = y;
			z2 = z1; z1 = z;
			sum += z * z;
		}

		steps[step] += sum / step_size;
	}
};

/**
 * @typedef {object} Loudness
 * @property {number} loudness - On average, in LUFS
 * @property {number} loudest - Of the loudest 0.4 seconds, in LUFS
 * @property {number} peak - Of the highest sample, in dBFS. More than 0 is cut off when playing it
 * @property {{ start: number, end: number }} silence - Seconds before and after what can be heard
 */

/**
 * Measure how loud a sound is.
 * @param {Float32Array[]} channels - One or two of the same length
 * @param {number} sample_rate
 * @returns {Loudness|undefined} undefined if nothing in it can be heard
 */
const measure_loudness = (channels, sample_rate) => {
	const length = channels[0].length;
	let peak = 0, first = length, last = -1;

	for (const samples of channels) {
		for (let i = 0; i < length; i++) {
			const level = Math.abs(samples[i]);
			if (level > peak)
				peak = level;

			if (level >= SILENCE_LEVEL) {
				if (i < first)
					first = i;

				if (i > last)
					last = i;
			}
		}
	}

	if (last === -1)
		return undefined;

	// a shorter sound is a single block with silence after it, as it also sounds less loud than a longer one.
	const step_size = Math.round(sample_rate / STEPS_PER_SECOND);
	const steps = new Float64Array(Math.max(Math.floor(length / step_size), STEPS_PER_BLOCK));
	const filters = get_filters(sample_rate);
	for (const samples of channels)
		add_power(samples, filters, step_size, steps);

	const blocks = [];
	for (let i = 0; i + STEPS_PER_BLOCK <= steps.length; i++)
		blocks.push(get_average(steps.subarray(i, i + STEPS_PER_BLOCK)));

	const loudest = blocks.reduce((max, power) => Math.max(max, power));
	const audible = blocks.filter(power => to_loudness(power) > MIN_LOUDNESS);
	const threshold = to_loudness(get_average(audible)) - MAX_BELOW_AVERAGE;
	const counted = audible.filter(power => to_loudness(power) > threshold);

	return {
		loudness: to_loudness(counted.length > 0 ? get_average(counted) : loudest),
		loudest: to_loudness(loudest),
		peak: 20 * Math.log10(peak),
		silence: { start: first / sample_rate, end: (length - 1 - last) / sample_rate }
	};
};

module.exports = { measure_loudness };
