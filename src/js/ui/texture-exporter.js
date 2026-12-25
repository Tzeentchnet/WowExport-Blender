/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>
	License: MIT

	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */
const core = require('../core');
const log = require('../log');
const util = require('util');
const path = require('path');
const generics = require('../generics');
const listfile = require('../casc/listfile');
const BLPFile = require('../casc/blp');
const BufferWrapper = require('../buffer');
const ExportHelper = require('../casc/export-helper');
const JSONWriter = require('../3D/writers/JSONWriter');
const webp = require('webp-wasm');

/**
 * Retrieve the fileDataID and fileName for a given fileDataID or fileName.
 * @param {number|string} input
 * @returns {object}
 */
const getFileInfoPair = (input) => {
	let fileName;
	let fileDataID;

	if (typeof input === 'number') {
		fileDataID = input;
		fileName = listfile.getByID(fileDataID) ?? listfile.formatUnknownFile(fileDataID, '.blp');
	} else {
		fileName = listfile.stripFileEntry(input);
		fileDataID = listfile.getByFilename(fileName);
	}

	return { fileName, fileDataID };
};

/**
 * Export BLP metadata to a JSON file.
 * @param {BLPFile} blp - The BLP file instance
 * @param {string} exportPath - The export path of the image file
 * @param {boolean} overwriteFiles - Whether to overwrite existing files
 * @returns {Promise<string>} Path of the JSON file
 */
const exportBLPMetadata = async (blp, exportPath, overwriteFiles) => {
	const jsonOut = ExportHelper.replaceExtension(exportPath, '.json');
	const json = new JSONWriter(jsonOut);
	json.addProperty('encoding', blp.encoding);
	json.addProperty('alphaDepth', blp.alphaDepth);
	json.addProperty('alphaEncoding', blp.alphaEncoding);
	json.addProperty('mipmaps', blp.containsMipmaps);
	json.addProperty('width', blp.width);
	json.addProperty('height', blp.height);
	json.addProperty('mipmapCount', blp.mapCount);
	json.addProperty('mipmapSizes', blp.mapSizes);

	await json.write(overwriteFiles);
	return jsonOut;
};

const FORMAT_EXTENSIONS = { PNG: '.png', WEBP: '.webp' };

/**
 * Get the file name that a texture is exported with.
 * @param {string} file_name
 * @param {number} file_data_id
 * @param {string} format - PNG, WEBP or BLP
 * @param {boolean} [is_local] - Files which are not from the game always keep their name
 * @returns {string}
 */
const get_export_name = (file_name, file_data_id, format, is_local = false) => {
	if (!is_local && !core.config.exportNamedFiles)
		file_name = path.join(path.dirname(file_name), file_data_id + (file_name.toLowerCase().endsWith('.blp') ? '.blp' : '.png'));

	return format === 'BLP' ? file_name : ExportHelper.replaceExtension(file_name, FORMAT_EXTENSIONS[format]);
};

/**
 * Write a texture to a file, along with its metadata if this is enabled.
 * @param {BufferWrapper} data - Contents of a BLP file
 * @param {string} export_path
 * @param {string} format - PNG, WEBP or BLP
 * @param {FileWriter} [export_paths]
 * @param {boolean} [overwrite]
 * @returns {Promise<string|undefined>} Path of the metadata
 */
const write_texture = async (data, export_path, format, export_paths, overwrite = core.config.overwriteFiles) => {
	if (!overwrite && await generics.fileExists(export_path)) {
		log.write('Skipping export of %s (file exists, overwrite disabled)', export_path);
		return;
	}

	if (format === 'BLP') {
		await data.writeToFile(export_path);
		await export_paths?.writeLine('BLP:' + export_path);
		return;
	}

	const { exportChannelMask, exportWebPQuality, exportBLPMeta } = core.config;
	const blp = new BLPFile(data);

	if (format === 'WEBP')
		await blp.saveToWebP(export_path, exportChannelMask, 0, exportWebPQuality);
	else
		await blp.saveToPNG(export_path, exportChannelMask);

	await export_paths?.writeLine(format + ':' + export_path);

	if (exportBLPMeta)
		return await exportBLPMetadata(blp, export_path, overwrite);
};

/**
 * Export texture files to the configured format.
 * @param {Array} files - Array of fileDataIDs or file paths
 * @param {boolean} isLocal - Whether files are local
 * @param {number} exportID - Export ID for tracking
 * @param {boolean} isMPQ - Whether files are from MPQ archives
 */
const exportFiles = async (files, isLocal = false, exportID = -1, isMPQ = false) => {
	const format = core.view.config.exportTextureFormat;

	if (format === 'CLIPBOARD') {
		const { fileName, fileDataID } = getFileInfoPair(files[0]);

		let data;
		if (isMPQ) {
			const raw_data = core.view.mpq.getFile(fileName);
			const buffer = Buffer.from(raw_data);
			data = new BufferWrapper(buffer);
		} else {
			data = await (isLocal ? BufferWrapper.readFile(fileName) : core.view.casc.getFile(fileDataID));
		}

		const blp = new BLPFile(data);
		const png = blp.toPNG(core.view.config.exportChannelMask);

		const clipboard = nw.Clipboard.get();
		clipboard.set(png.toBase64(), 'png', true);

		log.write('Copied texture to clipboard (%s)', fileName);
		core.setToast('success', util.format('Selected texture %s has been copied to the clipboard', fileName), null, -1, true);

		return;
	}

	const helper = new ExportHelper(files.length, 'texture');
	helper.start();

	const exportPaths = core.openLastExportStream();

	const overwriteFiles = isLocal || core.view.config.overwriteFiles;

	const manifest = { type: 'TEXTURES', exportID, succeeded: [], failed: [] };

	for (let fileEntry of files) {
		// Abort if the export has been cancelled.
		if (helper.isCancelled())
			return;
			
		const { fileName, fileDataID } = getFileInfoPair(fileEntry);
		const markFileName = get_export_name(fileName, fileDataID, format, isLocal);
		
		try {
			const exportPath = isLocal ? markFileName : ExportHelper.getExportPath(markFileName);

			if (overwriteFiles || !await generics.fileExists(exportPath)) {
				let data;
				if (isMPQ) {
					const raw_data = core.view.mpq.getFile(fileName);
					const buffer = Buffer.from(raw_data);
					data = new BufferWrapper(buffer);
				} else {
					data = await (isLocal ? BufferWrapper.readFile(fileName) : core.view.casc.getFile(fileDataID));
				}

				const file_ext = fileName.slice(fileName.lastIndexOf('.')).toLowerCase();

				if (file_ext === '.png' || file_ext === '.jpg') {
					// raw export for png/jpg (no blp conversion)
					await data.writeToFile(exportPath);
					await exportPaths?.writeLine(file_ext.slice(1).toUpperCase() + ':' + exportPath);
				} else {
					const metaPath = await write_texture(data, exportPath, format, exportPaths, overwriteFiles);
					if (metaPath !== undefined)
						manifest.succeeded.push({ type: 'META', fileDataID, file: metaPath });
				}
			} else {
				log.write('Skipping export of %s (file exists, overwrite disabled)', exportPath);
			}

			helper.mark(markFileName, true);
			manifest.succeeded.push({ type: format, fileDataID, file: exportPath });
		} catch (e) {
			helper.mark(markFileName, false, e.message, e.stack);
			manifest.failed.push({ type: format, fileDataID });
		}
	}

	exportPaths?.close();

	helper.finish();
};

/**
 * Export a single texture by fileDataID.
 * @param {number} fileDataID - The fileDataID of the texture to export
 */
const exportSingleTexture = async (fileDataID) => {
	await exportFiles([fileDataID], false);
};

module.exports = { exportFiles, exportSingleTexture, getFileInfoPair, get_export_name, write_texture };