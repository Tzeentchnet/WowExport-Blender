/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// Shorter parts of a sound would not have enough waves of deep tones, and longer ones blur short noises.
const WINDOW_SECONDS = 0.04;

/**
 * Create a function which splits samples into their frequencies (FFT).
 * @param {number} size - A power of two
 * @returns {function(Float64Array, Float64Array)} Called with two sounds at once, which it replaces with the
 * real and imaginary part of the result.
 */
const create_transform = (size) => {
	const half = size / 2;
	const cos = Float64Array.from({ length: half }, (_, i) => Math.cos(2 * Math.PI * i / size));
	const sin = Float64Array.from({ length: half }, (_, i) => -Math.sin(2 * Math.PI * i / size));

	const reversed = new Uint32Array(size);
	for (let i = 1; i < size; i++)
		reversed[i] = (reversed[i >> 1] >> 1) | (i & 1 ? half : 0);

	const swap = (values, a, b) => {
		const value = values[a];
		values[a] = values[b];
		values[b] = value;
	};

	return (real, imaginary) => {
		for (let i = 0; i < size; i++) {
			if (reversed[i] > i) {
				swap(real, i, reversed[i]);
				swap(imaginary, i, reversed[i]);
			}
		}

		for (let length = 1, step = half; length < size; length *= 2, step /= 2) {
			for (let start = 0; start < size; start += 2 * length) {
				for (let i = 0; i < length; i++) {
					const a = start + i, b = a + length;
					const c = cos[i * step], s = sin[i * step];
					const re = real[b] * c - imaginary[b] * s;
					const im = real[b] * s + imaginary[b] * c;

					real[b] = real[a] - re;
					imaginary[b] = imaginary[a] - im;
					real[a] += re;
					imaginary[a] += im;
				}
			}
		}
	};
};

/**
 * Get how loud each frequency of a sound is over time. Each row is the same musical interval higher
 * than the one below it, which is how ears hear pitch.
 * @param {Float32Array[]} channels - One or more of the same length
 * @param {number} sample_rate
 * @param {object} options
 * @param {number} options.columns - Each of them is the same time
 * @param {number} options.rows
 * @param {number} options.lowest - In Hz
 * @param {number} options.highest - In Hz
 * @returns {Float32Array} Row by row from the highest frequency, in decibels. A tone which is as loud
 * as possible has 0, and frequencies that the file can't have are -Infinity.
 */
const get_spectrum = (channels, sample_rate, { columns, rows, lowest, highest }) => {
	const result = new Float32Array(columns * rows).fill(-Infinity);
	const length = channels[0].length;
	if (length === 0)
		return result;

	const size = 2 ** Math.round(Math.log2(sample_rate * WINDOW_SECONDS));
	const half = size / 2;
	const transform = create_transform(size);
	const window = Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / size));

	// two channels fit into one transformation, as sounds have no imaginary part.
	const [left, right = left] = channels;
	const real = new Float64Array(size), imaginary = new Float64Array(size), powers = new Float64Array(half + 1);

	// the sum of a window is half of its size, and that of a wave is half of its height.
	const scale = (4 / size) ** 2 / 4;

	const get_position = row => lowest * (highest / lowest) ** (row / rows) * size / sample_rate;
	const get_power = (row) => {
		const start = get_position(rows - 1 - row), end = get_position(rows - row);
		const center = (start + end) / 2;
		if (center > half)
			return 0;

		// deep tones have several rows between two values.
		const below = Math.floor(center);
		let power = powers[below] + ((powers[below + 1] ?? 0) - powers[below]) * (center - below);
		for (let i = Math.ceil(start); i < end && i <= half; i++)
			power = Math.max(power, powers[i]);

		return power;
	};

	const parts = Math.max(1, Math.ceil(length / columns / size));
	for (let column = 0; column < columns; column++) {
		powers.fill(0);

		for (let part = 0; part < parts; part++) {
			const start = Math.round((column + (part + 0.5) / parts) * length / columns) - half;
			real.fill(0);
			imaginary.fill(0);
			for (let i = Math.max(-start, 0), end = Math.min(size, length - start); i < end; i++) {
				real[i] = left[start + i] * window[i];
				imaginary[i] = right[start + i] * window[i];
			}

			transform(real, imaginary);
			for (let i = 0; i <= half; i++) {
				const other = (size - i) % size;
				powers[i] += (real[i] ** 2 + imaginary[i] ** 2 + real[other] ** 2 + imaginary[other] ** 2) * scale / parts;
			}
		}

		for (let row = 0; row < rows; row++)
			result[row * columns + column] = 10 * Math.log10(get_power(row));
	}

	return result;
};

/**
 * Get the highest sample of each part of a sound.
 * @param {Float32Array[]} channels
 * @param {number} columns
 * @returns {Float32Array}
 */
const get_peaks = (channels, columns) => {
	const peaks = new Float32Array(columns);
	for (const samples of channels) {
		for (let column = 0; column < columns; column++) {
			const start = Math.floor(column * samples.length / columns);
			const end = Math.min(Math.max(Math.floor((column + 1) * samples.length / columns), start + 1), samples.length);
			for (let i = start; i < end; i++)
				peaks[column] = Math.max(peaks[column], Math.abs(samples[i]));
		}
	}

	return peaks;
};

module.exports = { get_spectrum, get_peaks };
