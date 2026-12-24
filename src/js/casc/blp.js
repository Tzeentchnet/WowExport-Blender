/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>
	License: MIT

	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */
const BufferWrapper = require('../buffer');
const PNGWriter = require('../png-writer');
const webp = require('webp-wasm');
const staging = require('../staging');

const DXT1 = 0x1;
const DXT3 = 0x2;
const DXT5 = 0x4;

const BLP_MAGIC = 0x32504c42;

const DDS_MAGIC = 0x20534444;
const DDS_HEADER_SIZE = 128;

// reused for each block of a compressed image, as allocating these is slow.
const BLOCK_COLOURS = new Float64Array(4 * 4); // not rounded, as that depends on what they are written to.
const BLOCK_ALPHA = new Uint8Array(16);
const BLOCK_ALPHA_PALETTE = new Uint8Array(8);

/**
 * Unpack the four colours (RGBA) used by a compressed block into BLOCK_COLOURS.
 * @param {Buffer} data
 * @param {number} ofs
 * @param {boolean} isDXT1
 * @private
 */
const unpackColours = (data, ofs, isDXT1) => {
	const a = data[ofs] | (data[ofs + 1] << 8);
	const b = data[ofs + 2] | (data[ofs + 3] << 8);

	for (let i = 0; i < 2; i++) {
		const value = i === 0 ? a : b;
		const red = (value >> 11) & 0x1F;
		const green = (value >> 5) & 0x3F;
		const blue = value & 0x1F;

		BLOCK_COLOURS[i * 4] = (red << 3) | (red >> 2);
		BLOCK_COLOURS[i * 4 + 1] = (green << 2) | (green >> 4);
		BLOCK_COLOURS[i * 4 + 2] = (blue << 3) | (blue >> 2);
		BLOCK_COLOURS[i * 4 + 3] = 255;
	}

	const hasTransparent = isDXT1 && a <= b;
	for (let i = 0; i < 3; i++) {
		const c = BLOCK_COLOURS[i];
		const d = BLOCK_COLOURS[i + 4];

		BLOCK_COLOURS[i + 8] = hasTransparent ? (c + d) / 2 : (2 * c + d) / 3;
		BLOCK_COLOURS[i + 12] = hasTransparent ? 0 : (c + 2 * d) / 3;
	}

	BLOCK_COLOURS[8 + 3] = 255;
	BLOCK_COLOURS[12 + 3] = hasTransparent ? 0 : 255;
};

/**
 * Unpack the alpha of a DXT3 block into BLOCK_ALPHA.
 * @param {Buffer} data
 * @param {number} ofs
 * @private
 */
const unpackAlphaDXT3 = (data, ofs) => {
	for (let i = 0; i < 8; i++) {
		const quant = data[ofs + i];
		const low = quant & 0x0F;
		const high = quant & 0xF0;

		BLOCK_ALPHA[2 * i] = low | (low << 4);
		BLOCK_ALPHA[2 * i + 1] = high | (high >> 4);
	}
};

/**
 * Unpack the alpha of a DXT5 block into BLOCK_ALPHA.
 * @param {Buffer} data
 * @param {number} ofs
 * @private
 */
const unpackAlphaDXT5 = (data, ofs) => {
	const a0 = data[ofs];
	const a1 = data[ofs + 1];

	BLOCK_ALPHA_PALETTE[0] = a0;
	BLOCK_ALPHA_PALETTE[1] = a1;

	if (a0 <= a1) {
		for (let i = 1; i < 5; i++)
			BLOCK_ALPHA_PALETTE[i + 1] = ((5 - i) * a0 + i * a1) / 5;

		BLOCK_ALPHA_PALETTE[6] = 0;
		BLOCK_ALPHA_PALETTE[7] = 255;
	} else {
		for (let i = 1; i < 7; i++)
			BLOCK_ALPHA_PALETTE[i + 1] = ((7 - i) * a0 + i * a1) / 7;
	}

	for (let i = 0; i < 2; i++) {
		const pos = ofs + 2 + i * 3;
		const value = data[pos] | (data[pos + 1] << 8) | (data[pos + 2] << 16);

		for (let j = 0; j < 8; j++)
			BLOCK_ALPHA[i * 8 + j] = BLOCK_ALPHA_PALETTE[(value >> 3 * j) & 0x07];
	}
};

class BLPImage {
	/**
	 * Construct a new BLPImage instance.
	 * @param {BufferWrapper}
	 */
	constructor(data) {
		this.data = data;

		// Check magic value..
		if (this.data.readUInt32LE() !== BLP_MAGIC)
			throw new Error('Provided data is not a BLP file (invalid header magic).');

		// Check the BLP file type..
		let type = this.data.readUInt32LE();
		if (type !== 1)
			throw new Error('Unsupported BLP type: ' + type);

		// Read file flags..
		this.encoding = this.data.readUInt8();
		this.alphaDepth = this.data.readUInt8();
		this.alphaEncoding = this.data.readUInt8();
		this.containsMipmaps = this.data.readUInt8();

		// Read file dimensions..
		this.width = this.data.readUInt32LE();
		this.height = this.data.readUInt32LE();

		// Read mipmap data..
		this.mapOffsets = this.data.readUInt32LE(16);
		this.mapSizes = this.data.readUInt32LE(16);

		// Calculate available mipmaps..
		this.mapCount = 0;
		for (let ofs of this.mapOffsets) {
			if (ofs !== 0)
				this.mapCount++;
		}

		// Read colour palette..
		this.palette = [];
		if (this.encoding === 1) {
			for (let i = 0; i < 256; i++)
				this.palette[i] = this.data.readUInt8(4);
		}

		this.dataURL = null;
	}

	/**
	 * Encode this image as a data URL and return it.
	 * @param {number} mask
	 * @param {number} mipmap
	 * @returns {string}
	 */
	getDataURL(mask = 0b1111, mipmap = 0) {
		return this.toCanvas(mask, mipmap).toDataURL();
	}

	/**
	 * Return a canvas with this BLP painted onto it.
	 * @param {number} mask
	 * @param {number} mipmap
	 */
	toCanvas(mask = 0b1111, mipmap = 0) {
		const canvas = document.createElement('canvas');

		if (mipmap == 0) {
			canvas.width = this.width;
			canvas.height = this.height;
		} else {
			const scale = Math.pow(2, mipmap);
			canvas.width = this.width / scale;
			canvas.height = this.height / scale;
		}

		this.drawToCanvas(canvas, mipmap, mask);
		return canvas;
	}

	/**
	 * Retrieve this BLP as a PNG image.
	 * @param {number} mask 
	 * @param {number} mipmap 
	 * @returns {BufferWrapper}
	 */
	toPNG(mask = 0b1111, mipmap = 0) {
		this._prepare(mipmap);

		const png = new PNGWriter(this.scaledWidth, this.scaledHeight);
		const pixelData = png.getPixelData();

		switch (this.encoding) {
			case 1: this._getUncompressed(pixelData, mask); break;
			case 2: this._getCompressed(pixelData, mask); break;
			case 3: this._marshalBGRA(pixelData, mask); break;
		}

		return png.getBuffer();
	}

	/**
	 * Retrieve this BLP as a texture for a model. This is a PNG image, unless it is staged for
	 * a .blend file: Blender reads the compressed data of the game as is, which is both faster
	 * and smaller than encoding a PNG that it then has to decode.
	 * @param {number} mask
	 * @returns {BufferWrapper}
	 */
	toModelTexture(mask = 0b1111) {
		const dds = staging.is_active() && mask === 0b1111 ? this.toDDS() : null;
		return dds ?? this.toPNG(mask);
	}

	/**
	 * Retrieve the compressed data of this BLP as a DDS image, without mipmaps.
	 * @returns {BufferWrapper|null} null if this BLP is not compressed.
	 */
	toDDS() {
		if (this.encoding !== 2 || this.width % 4 !== 0 || this.height % 4 !== 0)
			return null;

		this._prepare(0);

		const flags = this._getCompression();
		const size = (this.width / 4) * (this.height / 4) * (flags === DXT1 ? 8 : 16);
		if (this.rawData.length < size)
			return null;

		const dds = BufferWrapper.alloc(DDS_HEADER_SIZE + size, true);
		dds.writeUInt32LE(DDS_MAGIC);
		dds.writeUInt32LE(DDS_HEADER_SIZE - 4);
		dds.writeUInt32LE(0x81007); // caps, height, width, pixel format and linear size are set
		dds.writeUInt32LE(this.height);
		dds.writeUInt32LE(this.width);
		dds.writeUInt32LE(size);
		dds.seek(76);
		dds.writeUInt32LE(32); // size of the pixel format
		dds.writeUInt32LE(0x4); // four character code is set
		dds.writeUInt32LE(flags === DXT1 ? 0x31545844 : (flags === DXT3 ? 0x33545844 : 0x35545844));
		dds.seek(108);
		dds.writeUInt32LE(0x1000); // texture
		dds.seek(DDS_HEADER_SIZE);
		dds.writeBuffer(this.rawData.subarray(0, size));
		dds.seek(0);

		return dds;
	}

	/**
	 * Get the type of block compression used by this BLP.
	 * @returns {number}
	 * @private
	 */
	_getCompression() {
		return this.alphaDepth > 1 ? (this.alphaEncoding === 7 ? DXT5 : DXT3) : DXT1;
	}

	/**
	 * Save this BLP as PNG file.
	 * @param {string} file
	 * @param {number} mask
	 * @param {number} mipmap
	 */
	async saveToPNG(file, mask = 0b1111, mipmap = 0) {
		return await this.toPNG(mask, mipmap).writeToFile(file);
	}

	/**
	 * Convert this BLP to WebP format.
	 * @param {number} mask
	 * @param {number} mipmap
	 * @param {number} quality - Quality setting (1-100), 100 = lossless
	 * @returns {Promise<Buffer>}
	 */
	async toWebP(mask = 0b1111, mipmap = 0, quality = 90) {
		this._prepare(mipmap);

		// Create RGBA pixel data buffer
		const pixelData = Buffer.alloc(this.scaledWidth * this.scaledHeight * 4);

		switch (this.encoding) {
			case 1: this._getUncompressed(pixelData, mask); break;
			case 2: this._getCompressed(pixelData, mask); break;
			case 3: this._marshalBGRA(pixelData, mask); break;
		}

		const imgData = {
			data: pixelData,
			width: this.scaledWidth,
			height: this.scaledHeight
		};

		const options = quality === 100
			? { lossless: true }
			: { quality: quality, lossless: false };

		const webpBuffer = await webp.encode(imgData, options);

		return webpBuffer;
	}

	/**
	 * Save this BLP as WebP file.
	 * @param {string} file
	 * @param {number} mask
	 * @param {number} mipmap
	 * @param {number} quality - Quality setting (1-100), 100 = lossless
	 */
	async saveToWebP(file, mask = 0b1111, mipmap = 0, quality = 90) {
		const webpBuffer = await this.toWebP(mask, mipmap, quality);
		await new BufferWrapper(webpBuffer).writeToFile(file);
	}

	/**
	 * Prepare BLP for processing.
	 * @param {number} mipmap 
	 */
	_prepare(mipmap = 0) {
		// Constrict the requested mipmap to a valid range..
		mipmap = Math.max(0, Math.min(mipmap || 0, this.mapCount - 1));

		// Calculate the scaled dimensions..
		this.scale = Math.pow(2, mipmap);
		this.scaledWidth = Math.max(1, Math.floor(this.width / this.scale));
		this.scaledHeight = Math.max(1, Math.floor(this.height / this.scale));
		this.scaledLength = this.scaledWidth * this.scaledHeight;

		// Extract the raw data we need..
		this.data.seek(this.mapOffsets[mipmap]);
		this.rawData = this.data.readBuffer(this.mapSizes[mipmap], false);
	}

	/**
	 * Draw the contents of this BLP file onto a canvas.
	 * @param {HTMLElement} canvas 
	 * @param {number} mipmap 
	 * @param {number} mask
	 */
	drawToCanvas(canvas, mipmap = 0, mask = 0b1111) {
		this._prepare(mipmap);

		const ctx = canvas.getContext('2d');
		const canvasData = ctx.createImageData(this.scaledWidth, this.scaledHeight);

		switch (this.encoding) {
			case 1: this._getUncompressed(canvasData.data, mask); break;
			case 2: this._getCompressed(canvasData.data, mask); break;
			case 3: this._marshalBGRA(canvasData.data, mask); break;
		}

		ctx.putImageData(canvasData, 0, 0);
	}

	/**
	 * Get the contents of this BLP as a BufferWrapper instance.
	 * @param {number} mipmap 
	 * @param {number} mask 
	 * @returns {BufferWrapper}
	 */
	toBuffer(mipmap = 0, mask = 0b1111) {
		this._prepare(mipmap);

		switch (this.encoding) {
			case 1: return this._getUncompressed(null, mask);
			case 2: return this._getCompressed(null, mask);
			case 3: return this._marshalBGRA(null, mask);
		}
	}

	/**
	 * Get the contents of this raw BLP mipmap as a Buffer instance.
	 * @param {number} mipmap 
	 * @param {number} mask 
	 * @returns {Buffer}
	 */
	getRawMipmap(mipmap = 0) {
		this._prepare(mipmap);
		return Buffer.from(this.rawData);
	}

	/**
	 * Get all raw mipmap levels for GPU compressed upload.
	 * @returns {Array<{data: Uint8Array, width: number, height: number}>}
	 */
	get_raw_mipmaps() {
		const mipmaps = [];
		for (let i = 0; i < this.mapCount; i++) {
			this._prepare(i);
			mipmaps.push({
				data: new Uint8Array(this.rawData),
				width: this.scaledWidth,
				height: this.scaledHeight
			});
		}
		return mipmaps;
	}

	/**
	 * Get the contents of this BLP as an RGBA UInt8 array.
	 * @param {number} mipmap 
	 * @param {number} mask
	 */
	toUInt8Array(mipmap = 0, mask = 0b1111) {
		this._prepare(mipmap);

		const arr = new Uint8Array(this.scaledWidth * this.scaledHeight * 4);
		switch (this.encoding) {
			case 1: this._getUncompressed(arr, mask); break;
			case 2: this._getCompressed(arr, mask); break;
			case 3: this._marshalBGRA(arr, mask); break;
		}

		return arr;
	}
	
	/**
	 * Calculate the alpha using this files alpha depth.
	 * @param {number} index Alpha index.
	 * @private
	 */
	_getAlpha(index) {
		let byte;
		switch (this.alphaDepth) {
			case 1:
				byte = this.rawData[this.scaledLength + Math.floor(index / 8)];
				return (byte & (0x01 << (index % 8))) === 0 ? 0x00 : 0xFF;

			case 4:
				byte = this.rawData[this.scaledLength + (index / 2)];
				return (index % 2 === 0 ? (byte & 0x0F) << 4 : byte & 0xF0);

			case 8:
				return this.rawData[this.scaledLength + index];

			default:
				return 0xFF;
		}
	}

	/**
	 * Extract compressed data.
	 * @param {ImageData} canvasData
	 * @param {number} mask
	 * @private
	 */
	_getCompressed(canvasData, mask = 0b1111) {
		const flags = this._getCompression();
		const data = canvasData ? canvasData : Buffer.alloc(this.scaledWidth * this.scaledHeight * 4);

		const raw = this.rawData;
		const sw = this.scaledWidth;
		const sh = this.scaledHeight;

		const isDXT1 = flags === DXT1;
		const blockBytes = isDXT1 ? 8 : 16;

		let pos = 0;
		for (let y = 0; y < sh; y += 4) {
			for (let x = 0; x < sw; x += 4) {
				if (raw.length === pos)
					continue;

				const colourPos = isDXT1 ? pos : pos + 8;
				unpackColours(raw, colourPos, isDXT1);

				if (flags === DXT3)
					unpackAlphaDXT3(raw, pos);
				else if (flags === DXT5)
					unpackAlphaDXT5(raw, pos);

				for (let pY = 0; pY < 4 && y + pY < sh; pY++) {
					const packed = raw[colourPos + 4 + pY];
					let pixel = 4 * (sw * (y + pY) + x);

					for (let pX = 0; pX < 4 && x + pX < sw; pX++) {
						const colour = ((packed >> (2 * pX)) & 0x3) * 4;
						const alpha = isDXT1 ? BLOCK_COLOURS[colour + 3] : BLOCK_ALPHA[pY * 4 + pX];

						data[pixel] = (mask & 0b1) ? BLOCK_COLOURS[colour] : 0;
						data[pixel + 1] = (mask & 0b10) ? BLOCK_COLOURS[colour + 1] : 0;
						data[pixel + 2] = (mask & 0b100) ? BLOCK_COLOURS[colour + 2] : 0;
						data[pixel + 3] = (mask & 0b1000) ? alpha : 255;
						pixel += 4;
					}
				}

				pos += blockBytes;
			}
		}

		if (!canvasData)
			return new BufferWrapper(data);
	}

	/**
	 * Match the uncompressed data with the palette.
	 * @param {ImageData} canvasData
	 * @param {number} mask
	 * @returns {BufferWrapper|undefined}
	 * @private
	 */
	_getUncompressed(canvasData, mask) {
		if (canvasData) {
			for (let i = 0, n = this.scaledLength; i < n; i++) {
				const ofs = i * 4;
				const colour = this.palette[this.rawData[i]];
				
				canvasData[ofs] = (mask & 0b1) ? colour[2] : 0;
				canvasData[ofs + 1] = (mask & 0b10) ? colour[1] : 0;
				canvasData[ofs + 2] = (mask & 0b100) ? colour[0] : 0;
				canvasData[ofs + 3] = (mask & 0b1000) ? this._getAlpha(i) : 255;
			}
		} else {
			const buf = BufferWrapper.alloc(this.scaledLength * 4);
			for (let i = 0, n = this.scaledLength; i < n; i++) {
				const colour = this.palette[this.rawData[i]];
				buf.writeUInt8([
					(mask & 0b1) ? colour[2] : 0,
					(mask & 0b10) ? colour[1] : 0,
					(mask & 0b100) ? colour[0] : 0,
					(mask & 0b1000) ? this._getAlpha(i) : 255
				]);
			}
			buf.seek(0);
			return buf;
		}
	}

	/**
	 * Marshal a BGRA array into an RGBA ordered buffer.
	 * @param {ImageData} canvasData
	 * @param {number} mask
	 * @returns {BufferWrapper|undefined}
	 * @private
	 */
	_marshalBGRA(canvasData, mask) {
		const data = this.rawData;
		
		if (canvasData) {
			for (let i = 0, n = data.length / 4; i < n; i++) {
				let ofs = i * 4;
				canvasData[ofs] = (mask & 0b1) ? data[ofs + 2] : 0;
				canvasData[ofs + 1] = (mask & 0b10) ? data[ofs + 1] : 0;
				canvasData[ofs + 2] = (mask & 0b100) ? data[ofs] : 0;
				canvasData[ofs + 3] = (mask & 0b1000) ? data[ofs + 3] : 255;
			}
		} else {
			const buf = BufferWrapper.alloc(data.length);
			for (let i = 0, n = data.length / 4; i < n; i++) {
				let ofs = i * 4;
				buf.writeUInt8([
					(mask & 0b1) ? data[ofs + 2] : 0,
					(mask & 0b10) ? data[ofs + 1] : 0,
					(mask & 0b100) ? data[ofs] : 0,
					(mask & 0b1000) ? data[ofs + 3] : 255
				]);
			}
			buf.seek(0);
			return buf;
		}
	}
}

module.exports = BLPImage;