/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>
	License: MIT

	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */
const path = require('path');
const core = require('../core');
const listfile = require('../casc/listfile');

let _syncID = 0;

/**
 * Invoked when the texture ribbon element resizes.
 */
const onResize = (width) => {
	// Take the total available space of the texture ribbon element and reduce
	// it by the width of the next/previous buttons (30 each).
	width -= 60;

	// Divide the available space by the true size of the slot elements.
	// Slot = 64 width, 1 + 1 border, 5 + 5 margin.
	core.view.textureRibbonSlotCount = Math.floor(width / 76);
};

/**
 * Reset the texture ribbon.
 */
const reset = () => {
	core.view.textureRibbonStack = [];
	core.view.textureRibbonPage = 0;
	core.view.contextMenus.nodeTextureRibbon = null;

	return ++_syncID;
};

/**
 * Set the file displayed in a given ribbon slot.
 * @param {number} slotIndex
 * @param {number} fileDataID
 * @param {number} syncID
 */
const setSlotFile = (slotIndex, fileDataID, syncID) => {
	// Only accept data from the latest preparation.
	if (syncID !== _syncID)
		return;

	const slot = core.view.textureRibbonStack[slotIndex];
	if (slot) {
		slot.fileDataID = fileDataID;

		const fileName = listfile.getByID(fileDataID) ?? fileDataID.toString();
		slot.fileName = fileName;
		slot.displayName = path.basename(fileName, path.extname(fileName));
	}
};

/**
 * Set the file displayed in a given ribbon slot (legacy - uses file path instead of fileDataID).
 * @param {number} slotIndex
 * @param {string} filePath
 * @param {number} syncID
 */
const setSlotFileLegacy = (slotIndex, filePath, syncID) => {
	if (syncID !== _syncID)
		return;

	const slot = core.view.textureRibbonStack[slotIndex];
	if (slot) {
		slot.fileDataID = 0;
		slot.fileName = filePath;
		slot.displayName = path.basename(filePath, path.extname(filePath));
	}
};

/**
 * Set the render source for a given ribbon slot.
 * @param {number} slotIndex 
 * @param {string} src 
 * @param {number} syncID
 */
const setSlotSrc = (slotIndex, src, syncID) => {
	// Only accept data from the latest preparation.
	if (syncID !== _syncID)
		return;

	const slot = core.view.textureRibbonStack[slotIndex];
	if (slot)
		slot.src = src;
};

/**
 * Set the image for a given ribbon slot which is not a file, such as the skin
 * of a character, which is composed of several textures.
 * @param {number} slotIndex
 * @param {string} name
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array} pixels - RGBA
 * @param {number} syncID
 */
const setSlotPixels = (slotIndex, name, width, height, pixels, syncID) => {
	// Only accept data from the latest preparation.
	if (syncID !== _syncID)
		return;

	const slot = core.view.textureRibbonStack[slotIndex];
	if (!slot)
		return;

	const image = new ImageData(new Uint8ClampedArray(pixels), width, height);

	// Same as for files, the preview does not show the alpha channel.
	for (let i = 3; i < image.data.length; i += 4)
		image.data[i] = 255;

	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	canvas.getContext('2d').putImageData(image, 0, 0);

	slot.fileDataID = 0;
	slot.fileName = '';
	slot.displayName = name;
	slot.src = canvas.toDataURL();
	slot.width = width;
	slot.height = height;
};

/**
 * Make a given ribbon slot empty.
 * @param {number} slotIndex
 * @param {number} syncID
 */
const clearSlot = (slotIndex, syncID) => {
	// Only accept data from the latest preparation.
	if (syncID !== _syncID)
		return;

	const slot = core.view.textureRibbonStack[slotIndex];
	if (slot)
		Object.assign(slot, createEmptySlot());
};

const createEmptySlot = () => {
	return { fileDataID: 0, displayName: 'Empty', fileName: '', src: '' };
};

/**
 * Add an empty slot to the texture ribbon.
 * @returns {number}
 */
const addSlot = () => {
	const stack = core.view.textureRibbonStack;
	const slotIndex = stack.length;

	stack.push(createEmptySlot());
	return slotIndex;
};

module.exports = {
	reset,
	setSlotFile,
	setSlotFileLegacy,
	setSlotSrc,
	setSlotPixels,
	clearSlot,
	onResize,
	addSlot
};