/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const zlib = require('zlib');

// Prototype: writes .blend files without Blender, by copying and filling in the structures of a
// "seed" file which Blender saved once. The file describes its own structures (its DNA), so their
// layout does not have to be known here, only the names of fields.

const HEADER_SIZE = 17; // of files since Blender 5.0
const BLOCK_SIZE = 32;
const FRAME_SIZE = 1024 * 1024; // Blender compresses files in pieces of this size

const FIELD = /^([^\[.]+)(?:\[(\d+)\])?$/;

const parse_dna = data => {
	let pos = 8;
	const read_strings = () => {
		const list = [];
		const count = data.readUInt32LE(pos);
		pos += 4;
		for (let i = 0; i < count; i++) {
			const end = data.indexOf(0, pos);
			list.push(data.toString('latin1', pos, end));
			pos = end + 1;
		}

		pos = ((pos + 3) & ~3) + 4;
		return list;
	};

	const names = read_strings();
	const types = read_strings();
	const sizes = types.map((_, i) => data.readUInt16LE(pos + i * 2));
	pos = ((pos + types.length * 2 + 3) & ~3) + 4;

	const structs = new Map();
	const count = data.readUInt32LE(pos);
	pos += 4;
	for (let index = 0; index < count; index++) {
		const type = data.readUInt16LE(pos);
		const field_count = data.readUInt16LE(pos + 2);
		pos += 4;

		const fields = new Map();
		let offset = 0;
		for (let i = 0; i < field_count; i++, pos += 4) {
			const type = data.readUInt16LE(pos);
			const name = names[data.readUInt16LE(pos + 2)];
			const is_pointer = name.includes('*');
			const length = [...name.matchAll(/\[(\d+)\]/g)].reduce((total, match) => total * Number(match[1]), 1);
			const size = is_pointer ? 8 : sizes[type];
			fields.set(name.replace(/^\(?\**/, '').replace(/[\[)].*/, ''), { type: is_pointer ? 'pointer' : types[type], offset, size, length });
			offset += size * length;
		}

		structs.set(types[type], { name: types[type], index, size: sizes[type], fields });
	}

	return structs;
};

const WRITERS = {
	pointer: (data, value, offset) => { data.writeUInt32LE(value, offset); data.writeUInt32LE(0, offset + 4); },
	float: (data, value, offset) => data.writeFloatLE(value, offset),
	int: (data, value, offset) => data.writeInt32LE(value, offset),
	uint: (data, value, offset) => data.writeUInt32LE(value, offset),
	short: (data, value, offset) => data.writeInt16LE(value, offset),
	ushort: (data, value, offset) => data.writeUInt16LE(value, offset),
	char: (data, value, offset) => data.writeUInt8(value, offset),
	uchar: (data, value, offset) => data.writeUInt8(value, offset),
	int8_t: (data, value, offset) => data.writeInt8(value, offset),
	int64_t: (data, value, offset) => data.writeBigInt64LE(BigInt(value), offset)
};

/** @returns {number} where the data of the block starts */
const write_block_header = (out, pos, code, struct, address, count, size) => {
	out.write(code, pos, 4, 'latin1');
	out.writeUInt32LE(struct, pos + 4);
	out.writeUInt32LE(address, pos + 8);
	out.writeUInt32LE(0, pos + 12);
	out.writeUInt32LE(size, pos + 16);
	out.writeUInt32LE(0, pos + 20);
	out.writeUInt32LE(count, pos + 24);
	out.writeUInt32LE(0, pos + 28);
	return pos + BLOCK_SIZE;
};

/** Some data and the address it is referred to by. */
class Block {
	constructor(code, struct, count, data, address) {
		this.code = code;
		this.struct = struct;
		this.count = count;
		this.data = data;
		this.address = address;
	}
}

/** A data-block, such as an object or a material, with everything that belongs to it. */
class DataBlock {
	constructor(blocks) {
		this.blocks = blocks;
	}

	get root() {
		return this.blocks[0];
	}

	find(struct) {
		return this.blocks.find(block => block.struct.name === struct);
	}
}

class BlendFile {
	/**
	 * @param {Buffer} seed - Contents of an uncompressed .blend file.
	 */
	constructor(seed) {
		this.header = seed.subarray(0, HEADER_SIZE);
		if (!this.header.toString('latin1').startsWith('BLENDER17-01v'))
			throw new Error('not an uncompressed .blend file of Blender 5.0 or newer');

		const raw = [];
		for (let pos = HEADER_SIZE; pos < seed.length;) {
			const size = Number(seed.readBigInt64LE(pos + 16));
			raw.push({
				code: seed.toString('latin1', pos, pos + 4),
				struct: seed.readUInt32LE(pos + 4),
				address: seed.readBigUInt64LE(pos + 8),
				count: Number(seed.readBigInt64LE(pos + 24)),
				data: Buffer.from(seed.subarray(pos + BLOCK_SIZE, pos + BLOCK_SIZE + size))
			});
			pos += BLOCK_SIZE + size;
		}

		this.dna = raw.find(block => block.code === 'DNA1');
		this.structs = parse_dna(this.dna.data);
		const by_index = [...this.structs.values()];
		this.raw_struct = by_index[0];

		// addresses only have to be unique, and are easier to work with if they are small.
		this.next_address = 0x100000;
		const addresses = new Map(raw.map(block => [block.address, this.allocate()]));
		for (const { data } of raw) {
			for (let i = 0; i + 8 <= data.length; i += 8) {
				if (data.readUInt32LE(i + 4) === 0 && data.readUInt32LE(i) < 0x10000)
					continue;

				const address = addresses.get(data.readBigUInt64LE(i));
				if (address !== undefined)
					WRITERS.pointer(data, address, i);
			}
		}

		this.datablocks = [];
		for (const { code, struct, address, count, data } of raw) {
			// a thumbnail, the DNA and the end of the file.
			if (['TEST', 'DNA1', 'ENDB'].includes(code))
				continue;

			const block = new Block(code, by_index[struct], count, data, addresses.get(address));
			if (code === 'DATA')
				this.datablocks.at(-1).blocks.push(block);
			else
				this.datablocks.push(new DataBlock([block]));
		}
	}

	allocate() {
		return this.next_address += 16;
	}

	/** Find a data-block by its name, which starts with two letters for its type. */
	find(name) {
		return this.datablocks.find(({ root }) => root.struct.fields.has('id') && this.get_string(root, 'id.name') === name);
	}

	/** Blocks filled with zeros. */
	create(struct, count = 1) {
		struct = this.structs.get(struct);
		return new Block('DATA', struct, count, Buffer.alloc(struct.size * count), this.allocate());
	}

	/** Arrays of numbers and strings, which have no structure. */
	raw(data) {
		if (typeof data === 'string')
			data = Buffer.from(data + '\0', 'utf8');
		else if (!Buffer.isBuffer(data))
			data = Buffer.from(data.buffer, data.byteOffset, data.byteLength);

		return new Block('DATA', this.raw_struct, 1, data, this.allocate());
	}

	/** An array of pointers, from blocks or their addresses. */
	pointers(blocks) {
		const data = Buffer.alloc(blocks.length * 8);
		blocks.forEach((block, i) => data.writeUInt32LE(block?.address ?? block ?? 0, i * 8));
		return this.raw(data);
	}

	/**
	 * Copy blocks, with pointers between them referring to the copies.
	 * @param {Block[]} blocks
	 * @returns {Block[]}
	 */
	copy(blocks) {
		const copies = blocks.map(block => new Block(block.code, block.struct, block.count, Buffer.from(block.data), this.allocate()));
		const addresses = new Map(blocks.map((block, i) => [block.address, copies[i].address]));
		for (const { data } of copies) {
			for (let i = 0; i + 8 <= data.length; i += 8) {
				const address = data.readUInt32LE(i + 4) === 0 ? addresses.get(data.readUInt32LE(i)) : undefined;
				if (address !== undefined)
					data.writeUInt32LE(address, i);
			}
		}

		return copies;
	}

	/** Get the block and all others it refers to, without those of the given structs. */
	collect(datablock, block, excluded) {
		const by_address = new Map(datablock.blocks.map(entry => [entry.address, entry]));
		const found = new Set([block]);
		for (const { data } of found) {
			for (let i = 0; i + 8 <= data.length; i += 8) {
				const other = data.readUInt32LE(i + 4) === 0 ? by_address.get(data.readUInt32LE(i)) : undefined;
				if (other !== undefined && !excluded.includes(other.struct.name))
					found.add(other);
			}
		}

		return [...found];
	}

	/** Get where a field is, such as "id.name" or "tail[1]". */
	field(struct, name) {
		let offset = 0;
		let field;
		for (const part of name.split('.')) {
			const [, key, index] = part.match(FIELD);
			struct = field === undefined ? struct : this.structs.get(field.type);
			field = struct?.fields.get(key);
			if (field === undefined)
				throw new Error('no field ' + name + ' in ' + struct?.name);

			offset += field.offset + (index === undefined ? 0 : field.size * Number(index));
		}

		return { offset, type: field.type, length: field.length };
	}

	/** Set fields of a block. Values are numbers, strings, blocks for pointers, or arrays of these. */
	set(block, values, index = 0) {
		for (const [name, value] of Object.entries(values)) {
			const field = this.field(block.struct, name);
			const offset = index * block.struct.size + field.offset;
			if (typeof value === 'string') {
				block.data.fill(0, offset, offset + field.length);
				block.data.write(value, offset, field.length - 1, 'utf8');
				continue;
			}

			const write = WRITERS[field.type];
			const size = field.type === 'pointer' ? 8 : this.structs.get(field.type)?.size ?? { float: 4, int: 4, uint: 4, short: 2, ushort: 2, int64_t: 8 }[field.type] ?? 1;
			const list = value !== null && value[Symbol.iterator] ? value : [value];
			let i = 0;
			for (const entry of list)
				write(block.data, entry === null ? 0 : entry.address ?? entry, offset + size * i++);
		}

		return block;
	}

	get_string(block, name) {
		const { offset, length } = this.field(block.struct, name);
		const end = block.data.indexOf(0, offset);
		return block.data.toString('utf8', offset, Math.min(end, offset + length));
	}

	get_pointer(block, name) {
		return block.data.readUInt32LE(this.field(block.struct, name).offset);
	}

	/** Make a linked list of blocks, which all start with pointers to the next and previous one. */
	link(block, name, items) {
		items.forEach((item, i) => {
			WRITERS.pointer(item.data, items[i + 1]?.address ?? 0, 0);
			WRITERS.pointer(item.data, items[i - 1]?.address ?? 0, 8);
		});

		const { offset } = this.field(block.struct, name);
		WRITERS.pointer(block.data, items[0]?.address ?? 0, offset);
		WRITERS.pointer(block.data, items.at(-1)?.address ?? 0, offset + 8);
	}

	/** @returns {Buffer} the uncompressed file */
	to_buffer() {
		const end = { code: 'ENDB', struct: { index: 0 }, count: 0, data: Buffer.alloc(0), address: 0 };
		const dna = { ...this.dna, struct: { index: 0 }, address: this.allocate() };
		const blocks = [...this.datablocks.flatMap(datablock => datablock.blocks), dna, end];

		const out = Buffer.allocUnsafe(blocks.reduce((size, { data, serialized }) => size + (serialized?.length ?? BLOCK_SIZE + data.length), HEADER_SIZE));
		let pos = this.header.copy(out);
		for (const { code, struct, count, data, address, serialized } of blocks) {
			if (serialized === undefined)
				pos = write_block_header(out, pos, code, struct.index, address, count, data.length);

			pos += (serialized ?? data).copy(out, pos);
		}

		return out;
	}

	/**
	 * Compress a file like Blender does, as separate frames with a table of their sizes.
	 * @param {Buffer} data
	 * @returns {Promise<Buffer>}
	 */
	static async compress(data) {
		const starts = Array.from({ length: Math.ceil(data.length / FRAME_SIZE) }, (_, i) => i * FRAME_SIZE);
		const sizes = starts.map(start => Math.min(FRAME_SIZE, data.length - start));
		const frames = await Promise.all(starts.map((start, i) => new Promise((resolve, reject) => {
			zlib.zstdCompress(data.subarray(start, start + sizes[i]), (error, result) => error ? reject(error) : resolve(result));
		})));

		const table = Buffer.alloc(8 + frames.length * 8 + 9);
		table.writeUInt32LE(0x184D2A5E, 0);
		table.writeUInt32LE(table.length - 8, 4);
		frames.forEach((frame, i) => {
			table.writeUInt32LE(frame.length, 8 + i * 8);
			table.writeUInt32LE(sizes[i], 12 + i * 8);
		});
		table.writeUInt32LE(frames.length, table.length - 9);
		table.writeUInt32LE(0x8F92EAB1, table.length - 4);
		return Buffer.concat([...frames, table]);
	}
}

module.exports = { BLOCK_SIZE, BlendFile, DataBlock, write_block_header };
