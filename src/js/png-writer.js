/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>
	License: MIT

	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */
const BufferWrapper = require('./buffer');

const FILTER_SUB = 1;
const FILTER_UP = 2;
const FILTER_AVERAGE = 3;
const FILTER_PAETH = 4;

const paeth = (left, up, upLeft) => {
	let distLeft = up - upLeft;
	let distUp = left - upLeft;
	let distUpLeft = distLeft + distUp;

	// this is a lot faster than Math.abs()
	if (distLeft < 0) distLeft = -distLeft;
	if (distUp < 0) distUp = -distUp;
	if (distUpLeft < 0) distUpLeft = -distUpLeft;

	if (distLeft <= distUp && distLeft <= distUpLeft)
		return left;

	return distUp <= distUpLeft ? up : upLeft;
};

/**
 * Get the filter which results in the smallest differences for a row, as those compress best.
 * @param {Buffer} row
 * @param {Uint8Array} prev Previous row
 * @param {number} bytesPerPixel
 * @returns {number}
 */
const selectFilter = (row, prev, bytesPerPixel) => {
	let none = 0, sub = 0, up = 0, average = 0, paethSum = 0;

	for (let x = 0, n = row.length; x < n; x++) {
		const value = row[x];
		const u = prev[x];
		const l = x >= bytesPerPixel ? row[x - bytesPerPixel] : 0;
		const ul = x >= bytesPerPixel ? prev[x - bytesPerPixel] : 0;

		let diff = value - l;
		none += value;
		sub += diff < 0 ? -diff : diff;

		diff = value - u;
		up += diff < 0 ? -diff : diff;

		diff = value - ((l + u) >> 1);
		average += diff < 0 ? -diff : diff;

		diff = value - paeth(l, u, ul);
		paethSum += diff < 0 ? -diff : diff;
	}

	const sums = [none, sub, up, average, paethSum];
	return sums.indexOf(Math.min(...sums));
};

/**
 * Apply adaptive filtering to image data.
 * @param {Buffer} data 
 * @param {number} width 
 * @param {number} height 
 * @param {number} bytesPerPixel
 * @returns {Buffer}
 */
const filter = (data, width, height, bytesPerPixel) => {
	const byteWidth = width * bytesPerPixel;
	const raw = Buffer.allocUnsafe((byteWidth + 1) * height);

	let prev = new Uint8Array(byteWidth);
	let rawOfs = 0;

	for (let y = 0; y < height; y++) {
		const row = data.subarray(y * byteWidth, (y + 1) * byteWidth);
		const type = selectFilter(row, prev, bytesPerPixel);
		raw[rawOfs++] = type;

		for (let x = 0; x < byteWidth; x++) {
			const left = x >= bytesPerPixel ? row[x - bytesPerPixel] : 0;
			let predicted = 0;

			if (type === FILTER_SUB)
				predicted = left;
			else if (type === FILTER_UP)
				predicted = prev[x];
			else if (type === FILTER_AVERAGE)
				predicted = (left + prev[x]) >> 1;
			else if (type === FILTER_PAETH)
				predicted = paeth(left, prev[x], x >= bytesPerPixel ? prev[x - bytesPerPixel] : 0);

			raw[rawOfs + x] = row[x] - predicted;
		}

		rawOfs += byteWidth;
		prev = row;
	}

	return raw;
};

// Takes less than half as long as the default of 6, for files which are 2 to 7% larger.
const COMPRESSION_LEVEL = 4;

class PNGWriter {
	/**
	 * Construct a new PNGWriter instance.
	 * @param {number} width
	 * @param {number} height
	 */
	constructor(width, height) {
		this.width = width;
		this.height = height;
		this.bytesPerPixel = 4;
		this.bitDepth = 8;
		this.colorType = 6; // RGBA
		this.data = Buffer.alloc(width * height * 4);
	}

	/**
	 * Get the internal pixel data for this PNG.
	 */
	getPixelData() {
		return this.data;
	}

	/**
	 * @returns {BufferWrapper}
	 */
	getBuffer() {
		const filtered = new BufferWrapper(filter(this.data, this.width, this.height, this.bytesPerPixel));
		const deflated = filtered.deflate(COMPRESSION_LEVEL);
		const buf = BufferWrapper.alloc(8 + 25 + deflated.byteLength + 12 + 12, false);

		// 8-byte PNG signature.
		buf.writeUInt32LE(0x474E5089);
		buf.writeUInt32LE(0x0A1A0A0D);

		const ihdr = BufferWrapper.alloc(4 + 13, false);
		ihdr.writeUInt32LE(0x52444849); // IHDR
		ihdr.writeUInt32BE(this.width); // Image width
		ihdr.writeUInt32BE(this.height); // Image height
		ihdr.writeUInt8(this.bitDepth); // Bit-depth
		ihdr.writeUInt8(this.colorType); // Colour type
		ihdr.writeUInt8(0); // Compression (0)
		ihdr.writeUInt8(0); // Filter (0)
		ihdr.writeUInt8(0); // Interlace (0)
		ihdr.seek(0);

		buf.writeUInt32BE(13);
		buf.writeBuffer(ihdr);
		buf.writeInt32BE(ihdr.getCRC32());

		const idat = BufferWrapper.alloc(4 + deflated.byteLength, false);
		idat.writeUInt32LE(0x54414449); // IDAT
		idat.writeBuffer(deflated);

		idat.seek(0);

		buf.writeUInt32BE(deflated.byteLength);
		buf.writeBuffer(idat);
		buf.writeInt32BE(idat.getCRC32());

		buf.writeUInt32BE(0);
		buf.writeUInt32LE(0x444E4549); // IEND
		buf.writeUInt32LE(0x826042AE); // CRC IEND

		return buf;
	}

	/**
	 * Write this PNG to a file.
	 * @param {string} file 
	 */
	async write(file) {
		return await this.getBuffer().writeToFile(file);
	}
}

module.exports = PNGWriter;