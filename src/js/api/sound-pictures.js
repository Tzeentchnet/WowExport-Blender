/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// Pictures of what sounds are like, as AI assistants can't listen to them.
const { get_spectrum, get_peaks } = require('../audio-spectrum');

// what most sounds have, as few people hear anything outside of it.
const LOWEST_FREQUENCY = 40;
const HIGHEST_FREQUENCY = 16000;
const FREQUENCY_LABELS = { 100: '100', 1000: '1k', 10000: '10k' };

// how much quieter than the loudest tone of a sound something can be to still be visible.
const VISIBLE_RANGE = 70;

// a sound with a tenth of the height of another one has about half of its loudness.
const LOUDNESS_EXPONENT = 0.6;

const TIME_STEPS = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200, 3600];
const MIN_LABEL_DISTANCE = 60;

const FONT = '13px "Segoe UI", system-ui, sans-serif';
const COLORS = { background: '#0b0d10', label: '#d5dae0', line: 'rgba(255, 255, 255, 0.22)', volume: '#7cc4ff' };
const MARGIN = { left: 32, bottom: 20, gap: 6 };
const VOLUME_PART = 0.22;

// from quiet to loud. Each is brighter than the one before it, so that this is also clear without colors.
const PITCH_COLORS = [[0, 0, 4], [40, 11, 84], [101, 21, 110], [159, 42, 99], [212, 72, 66], [245, 125, 21], [250, 193, 39], [252, 255, 164]];

/**
 * Get the color of a level.
 * @param {number} level - From 0 to 1
 * @returns {number[]}
 */
const get_color = (level) => {
	const position = Math.min(Math.max(level, 0), 1) * (PITCH_COLORS.length - 1);
	const index = Math.min(Math.floor(position), PITCH_COLORS.length - 2);
	return PITCH_COLORS[index].map((value, i) => Math.round(value + (PITCH_COLORS[index + 1][i] - value) * (position - index)));
};

const format_time = seconds => seconds < 60 ? seconds + ' s' : Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');

/**
 * Get which times to write below a sound.
 * @param {number} seconds - Length of the sound
 * @param {number} width - How much room there is
 * @returns {Array<{ position: number, text: string }>}
 */
const get_time_labels = (seconds, width) => {
	const step = TIME_STEPS.find(step => step / seconds * width >= MIN_LABEL_DISTANCE) ?? TIME_STEPS.at(-1);
	const labels = [];
	for (let i = 0; i * step <= seconds; i++) {
		// adding up would lead to numbers like 0.30000000000000004.
		const time = Number((i * step).toFixed(2));
		labels.push({ position: time / seconds * width, text: format_time(time) });
	}

	return labels;
};

const create_canvas = (width, height) => Object.assign(document.createElement('canvas'), { width, height });

/**
 * Draw how loud each pitch is over time.
 * @param {Float32Array[]} channels
 * @param {number} sample_rate
 * @param {number} width
 * @param {number} height
 * @returns {HTMLCanvasElement}
 */
const draw_pitch = (channels, sample_rate, width, height) => {
	const levels = get_spectrum(channels, sample_rate, { columns: width, rows: height, lowest: LOWEST_FREQUENCY, highest: HIGHEST_FREQUENCY });
	const loudest = levels.reduce((max, level) => Math.max(max, level), -Infinity);

	const canvas = create_canvas(width, height);
	const context = canvas.getContext('2d');
	const image = context.createImageData(width, height);

	for (const [i, level] of levels.entries())
		image.data.set([...get_color(loudest === -Infinity ? 0 : 1 + (level - loudest) / VISIBLE_RANGE), 255], i * 4);

	context.putImageData(image, 0, 0);
	return canvas;
};

/**
 * Draw the volume and pitch of a sound over time.
 * @param {Float32Array[]} channels
 * @param {number} sample_rate
 * @param {number} size
 * @returns {HTMLCanvasElement}
 */
const draw_sound = (channels, sample_rate, size) => {
	const canvas = create_canvas(size, size);
	const context = canvas.getContext('2d');
	context.fillStyle = COLORS.background;
	context.fillRect(0, 0, size, size);
	context.font = FONT;
	context.lineWidth = 1;

	const width = size - MARGIN.left;
	const volume_height = Math.round(size * VOLUME_PART);
	const top = volume_height + MARGIN.gap;
	const height = size - top - MARGIN.bottom;

	context.fillStyle = COLORS.volume;
	for (const [column, peak] of get_peaks(channels, width).entries()) {
		const level = Math.round(Math.min(peak, 1) ** LOUDNESS_EXPONENT * volume_height);
		context.fillRect(MARGIN.left + column, volume_height - level, 1, level);
	}

	context.drawImage(draw_pitch(channels, sample_rate, width, height), MARGIN.left, top);

	const draw_line = (x1, y1, x2, y2) => {
		context.strokeStyle = COLORS.line;
		context.beginPath();
		context.moveTo(x1, y1);
		context.lineTo(x2, y2);
		context.stroke();
	};

	context.fillStyle = COLORS.label;
	context.textAlign = 'right';
	context.textBaseline = 'middle';
	for (const [frequency, text] of Object.entries(FREQUENCY_LABELS)) {
		const y = Math.round(top + height * (1 - Math.log(frequency / LOWEST_FREQUENCY) / Math.log(HIGHEST_FREQUENCY / LOWEST_FREQUENCY))) + 0.5;
		context.fillText(text, MARGIN.left - 4, y);
		draw_line(MARGIN.left, y, size, y);
	}

	context.textBaseline = 'alphabetic';
	for (const { position, text } of get_time_labels(channels[0].length / sample_rate, width)) {
		const x = Math.floor(MARGIN.left + position) + 0.5;
		const text_width = context.measureText(text).width;
		context.textAlign = 'left';
		context.fillText(text, Math.min(Math.max(x - text_width / 2, 0), size - text_width), size - 5);
		draw_line(x, 0, x, size - MARGIN.bottom);
	}

	return canvas;
};

module.exports = { get_color, get_time_labels, draw_sound };
