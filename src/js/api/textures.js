/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const path = require('path');
const core = require('../core');
const BLPFile = require('../casc/blp');
const listfile = require('../casc/listfile');
const texture_exporter = require('../ui/texture-exporter');
const ApiError = require('./api-error');
const { get_page_params } = require('./params');
const { get_game } = require('./game');
const { find_file, search_files } = require('./files');
const { FOLDER_PARAM, OVERWRITE_PARAM, export_items } = require('./export-session');
const pictures = require('./pictures');

// bits of the setting exportChannelMask.
const CHANNELS = { R: 0b1, G: 0b10, B: 0b100, A: 0b1000 };

const TEXTURE_PARAM = { type: ['string', 'integer'], minLength: 1, description: 'File name of a texture in the game, such as interface/icons/inv_sword_39.blp, or its file data ID. See search_textures.' };

/**
 * Read a texture.
 * @param {string|number} reference - File name or file data ID
 * @param {string[]} [candidates] - Entries of the listfile to suggest similar names from
 * @returns {Promise<{ file_data_id: number, file: string, data: BufferWrapper, blp: BLPFile }>}
 */
const read_texture = async (reference, candidates) => {
	const { file_data_id, name } = find_file(reference, candidates);
	const data = await get_game().getFile(file_data_id);

	let blp;
	try {
		blp = new BLPFile(data);
	} catch {
		throw new ApiError('INVALID', (name ?? 'File ' + file_data_id) + ' is not a texture.');
	}

	data.seek(0);
	return { file_data_id, file: name ?? listfile.formatUnknownFile(file_data_id, '.blp'), data, blp };
};

const get_compression = ({ encoding, alphaDepth, alphaEncoding }) => {
	if (encoding === 2)
		return alphaDepth > 1 ? (alphaEncoding === 7 ? 'DXT5' : 'DXT3') : 'DXT1';

	return encoding === 1 ? 'palette' : 'none';
};

const search_textures = {
	title: 'Search textures',
	description: 'Find textures by words in their file names, which include icons, maps and everything else that is an image. Icons are in interface/icons, and most textures of a model are in the same folder as it. For those that a model uses, see describe_model.',
	params: {
		type: 'object',
		properties: {
			query: { type: 'string', minLength: 1, description: 'Words which all have to be in the file name, such as "interface/icons sword".' },
			...get_page_params(25, 500)
		},
		required: ['query']
	},

	run: async (params) => {
		get_game();

		const { total, items } = search_files(core.view.listfileTextures.map(listfile.parseFileEntry), params);
		return { total, textures: items };
	}
};

const describe_texture = {
	title: 'Describe a texture',
	description: 'Get the size of a texture and how it is stored. Its alpha channel is not always transparency, as many models use it for reflections or glows.',
	params: { type: 'object', properties: { texture: TEXTURE_PARAM }, required: ['texture'] },

	run: async (params) => {
		const { file, file_data_id, blp } = await read_texture(params.texture, core.view.listfileTextures);

		return {
			file,
			file_data_id,
			width: blp.width,
			height: blp.height,
			compression: get_compression(blp),
			alpha_bits: blp.alphaDepth,
			mipmaps: blp.mapCount
		};
	}
};

/**
 * Get the smallest version of a texture which is large enough to be shown with a size.
 * @param {{ width: number, height: number, mapCount: number }} blp
 * @param {number} size
 * @returns {number}
 */
const get_mipmap = ({ width, height, mapCount }, size) => {
	let mipmap = 0;
	while (mipmap + 1 < mapCount && Math.max(width, height) >> (mipmap + 1) >= size && Math.min(width, height) >> (mipmap + 1) >= 1)
		mipmap++;

	return mipmap;
};

const preview_textures = {
	title: 'Look at textures',
	description: 'Get a picture of up to 16 textures, with their number and file name below them, to choose between them without exporting any. All of them are drawn with the same size, their actual one is in the result.',
	params: {
		type: 'object',
		properties: {
			textures: { type: 'array', minItems: 1, maxItems: pictures.MAX_ITEMS, items: TEXTURE_PARAM },
			transparency: { type: 'boolean', default: false, description: 'Use the alpha channel as transparency, which is shown as checkers. This is right for leaves and hair, for example, but wrong for ground and many others which use it for something else.' }
		},
		required: ['textures']
	},

	run: async (params, context) => {
		get_game();

		return await pictures.create_picture(params.textures, texture => ({ texture }), context, async (reference, size) => {
			const { file, file_data_id, blp } = await read_texture(reference, core.view.listfileTextures);
			const image = blp.toCanvas(params.transparency ? 0b1111 : 0b0111, get_mipmap(blp, size));
			return { image, name: path.basename(file), details: { file, file_data_id, width: blp.width, height: blp.height } };
		});
	}
};

const export_textures = {
	title: 'Export textures',
	changes: 'files',
	description: 'Export textures to image files. Models are exported along with their textures, so this is only for using them on their own. Each one is reported separately, so check which of them are ok.',
	params: {
		type: 'object',
		properties: {
			textures: { type: 'array', minItems: 1, maxItems: 500, items: TEXTURE_PARAM },
			format: { type: 'string', enum: ['PNG', 'WEBP', 'BLP'], description: 'WEBP is smaller than PNG. BLP is the file of the game.' },
			channels: {
				type: 'array',
				minItems: 1,
				items: { type: 'string', enum: Object.keys(CHANNELS) },
				description: 'Color channels to include, others are black. Images without A are opaque. The setting of the user if left out. Not for BLP.'
			},
			quality: { type: 'integer', minimum: 1, maximum: 100, description: 'Quality of WEBP, where 100 is lossless. The setting of the user if left out.' },
			folder: FOLDER_PARAM,
			overwrite: OVERWRITE_PARAM
		},
		required: ['textures', 'format']
	},

	run: async (params, context) => {
		get_game();

		if (params.channels !== undefined && params.format === 'BLP')
			throw new ApiError('INVALID', 'channels cannot be used with the format BLP, which is not converted.');

		if (params.quality !== undefined && params.format !== 'WEBP')
			throw new ApiError('INVALID', 'quality can only be used with the format WEBP.');

		const mask = params.channels?.reduce((mask, channel) => mask | CHANNELS[channel], 0) ?? core.view.config.exportChannelMask;
		const quality = params.quality ?? core.view.config.exportWebPQuality;

		const report = await export_items(params, [...new Set(params.textures)], texture => ({ texture }), context, async (reference, { format, export_paths, claim }) => {
			const { file, file_data_id, data, blp } = await read_texture(reference);
			const out = claim(texture_exporter.get_export_name(file, file_data_id, format));
			await texture_exporter.write_texture(data, out, format, export_paths);
			return { file, file_data_id, width: blp.width, height: blp.height };
		}, { settings: { exportChannelMask: mask, exportWebPQuality: quality } });

		return {
			...report,
			channels: params.format === 'BLP' ? undefined : Object.keys(CHANNELS).filter(channel => mask & CHANNELS[channel]),
			quality: params.format === 'WEBP' ? quality : undefined
		};
	}
};

module.exports = { get_mipmap, operations: { search_textures, describe_texture, preview_textures, export_textures } };
