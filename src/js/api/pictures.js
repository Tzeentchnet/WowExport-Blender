/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// Pictures of models and textures, for choosing between them without exporting any. There is one
// picture for everything that was asked for, as this is easier to compare than one for each.
const core = require('../core');
const log = require('../log');
const recorder = require('../export-recorder');
const GLContext = require('../3D/gl/GLContext');
const PerspectiveCamera = require('../3D/camera/PerspectiveCamera');
const { fit_camera_to_positions } = require('../3D/camera/camera-fit');
const { update_hand_grip, render_worn_models } = require('../3D/renderers/worn-models');
const CharacterExporter = require('../3D/exporters/CharacterExporter');
const ApiError = require('./api-error');

const MAX_ITEMS = 16;

// AI models scale down what is larger, which would make the names hard to read.
const MAX_PICTURE_SIZE = 1536;
const MAX_ITEM_SIZE = 512;
const MAX_SINGLE_SIZE = 768;

// some assistants refuse results of more than about 1 MB. This is the size that it is sent with.
const MAX_ENCODED_LENGTH = 900 * 1024;
const JPEG_QUALITIES = [0.9, 0.8, 0.65, 0.5];

const LABEL_HEIGHT = 28;
const LABEL_FONT = '16px "Segoe UI", system-ui, sans-serif';
const GAP = 4;

const COLORS = { picture: '#202326', item: [0.36, 0.39, 0.42], label: '#ffffff', failed: '#ff9d8a', checkers: ['#5c636b', '#7b838c'] };
const CHECKER_SIZE = 16;

// models are drawn larger than they are shown, for smoother edges.
const RENDER_SCALE = 2;
const FIELD_OF_VIEW = 35;

const ANIM_STAND = 0;

let gl_context = null;

/**
 * Get the context for everything that is drawn or put together without showing it. The one
 * of the viewer is not used, as this only exists while its tab is open.
 * @param {string} message - What to tell the caller if there is none
 * @returns {GLContext}
 */
const get_gl_context = (message) => {
	if (typeof document === 'undefined')
		throw new ApiError('GPU_REQUIRED', message);

	// without alpha, as transparent parts of models would also make the picture transparent.
	if (gl_context === null || gl_context.gl.isContextLost())
		gl_context = new GLContext(document.createElement('canvas'), { alpha: false });

	return gl_context;
};

const get_picture_context = () => get_gl_context('Pictures can only be made inside of the application.');

/**
 * Get how to arrange items in a picture.
 * @param {number} count
 * @returns {{ columns: number, rows: number, size: number }} size is that of an item without its name
 */
const get_layout = (count) => {
	const columns = Math.ceil(Math.sqrt(count));
	const available = Math.floor(MAX_PICTURE_SIZE / columns) - LABEL_HEIGHT;
	return { columns, rows: Math.ceil(count / columns), size: Math.min(available, count === 1 ? MAX_SINGLE_SIZE : MAX_ITEM_SIZE) };
};

/**
 * Shorten a text in the middle, as names of files often differ at their end.
 * @param {string} text
 * @param {function(string): boolean} fits
 * @returns {string}
 */
const shorten = (text, fits) => {
	const letters = [...text];
	let shortened = text;

	for (let length = letters.length - 1; length > 1 && !fits(shortened); length--)
		shortened = letters.slice(0, Math.ceil(length / 2)).join('') + '…' + letters.slice(-Math.floor(length / 2)).join('');

	return shortened;
};

/**
 * Get the best quality of a picture which is not too large to send.
 * @param {function(number): string} encode - Called with a quality from 0 to 1
 * @returns {string}
 */
const encode_picture = (encode) => {
	let data = '';
	for (const quality of JPEG_QUALITIES) {
		data = encode(quality);
		if (data.length <= MAX_ENCODED_LENGTH)
			break;
	}

	return data;
};

/**
 * Draw a model as large as possible, from the same direction as previews.
 * @param {Array<ArrayLike<number>>} positions - Lists of coordinates which have to be in the picture
 * @param {number} size
 * @param {function(Float32Array, Float32Array)} render - Called with the matrices of the camera
 * @returns {Promise<HTMLCanvasElement>} which is used again for the next one
 */
const draw_positions = async (positions, size, render) => {
	const context = get_picture_context();
	const camera = new PerspectiveCamera(FIELD_OF_VIEW, 1, 1, 100);
	if (!fit_camera_to_positions(positions, camera))
		throw new ApiError('FAILED', 'This has nothing to show, for example because it only consists of particles.');

	context.canvas.width = context.canvas.height = size * RENDER_SCALE;

	// this is what the user has chosen for previews.
	await core.with_config({ modelViewerWireframe: false }, async () => {
		context.set_viewport(context.canvas.width, context.canvas.height);
		context.set_clear_color(...COLORS.item);
		context.set_depth_write(true);
		context.clear();
		render(camera.view_matrix, camera.projection_matrix);
	});

	return context.canvas;
};

/**
 * Draw an M2 along with everything that it wears.
 * @param {object} character
 * @param {M2RendererGL} character.renderer
 * @param {Map} [character.equipment_renderers]
 * @param {Map} [character.collection_renderers]
 * @param {Map} [character.part_renderers]
 * @param {number} size
 * @returns {Promise<HTMLCanvasElement>}
 */
const draw_m2 = async ({ renderer, equipment_renderers = new Map(), collection_renderers = new Map(), part_renderers = new Map() }, size) => {
	update_hand_grip(renderer, equipment_renderers);

	// characters would have their arms spread out otherwise.
	const { animations } = renderer.skelLoader ?? renderer.m2;
	if (animations?.length > 0) {
		await renderer.playAnimation(Math.max(animations.findIndex(animation => animation.id === ANIM_STAND), 0));
		renderer.updateAnimation(0);
	}

	const worn = new CharacterExporter(renderer, equipment_renderers, collection_renderers, part_renderers).get_equipment_geometry();
	const positions = [renderer.getVisiblePositions(), ...worn.map(({ renderer, vertices }) => renderer.getVisiblePositions(vertices))];

	const image = await draw_positions(positions, size, (view_matrix, projection_matrix) => {
		renderer.render(view_matrix, projection_matrix);
		render_worn_models(renderer, { equipment: equipment_renderers, collections: collection_renderers, skinned: part_renderers }, 0, view_matrix, projection_matrix);
	});

	// only known now, as drawing also updates which parts of worn items are invisible.
	if (renderer.hasMissingTextures() || worn.some(({ renderer }) => renderer.hasMissingTextures()))
		recorder.warn('Some parts are light blue, as their textures are not known or could not be loaded.');

	return image;
};

const draw_checkers = (context, x, y, width, height) => {
	context.save();
	context.beginPath();
	context.rect(x, y, width, height);
	context.clip();

	for (let row = 0; row * CHECKER_SIZE < height; row++) {
		for (let column = 0; column * CHECKER_SIZE < width; column++) {
			context.fillStyle = COLORS.checkers[(row + column) % 2];
			context.fillRect(x + column * CHECKER_SIZE, y + row * CHECKER_SIZE, CHECKER_SIZE, CHECKER_SIZE);
		}
	}

	context.restore();
};

/**
 * Create a picture of several items, with their number and name below them. If one of them
 * fails, the others are still part of it.
 * @template T
 * @param {T[]} items
 * @param {function(T): object} get_reference - How the caller refers to an item
 * @param {{ on_progress: function, signal?: AbortSignal }} context
 * @param {function(T, number): Promise<{ image: HTMLCanvasElement, name: string, details: object }>} draw_item - Called
 * with the size that it is shown with. The image can be smaller or larger, and is on top of checkers if it is transparent.
 * @returns {Promise<object>}
 */
const create_picture = async (items, get_reference, context, draw_item) => {
	// so that there is one error for all of them.
	get_picture_context();

	const { columns, rows, size } = get_layout(items.length);
	const shown_size = size - GAP;
	const canvas = document.createElement('canvas');
	canvas.width = columns * size;
	canvas.height = rows * (size + LABEL_HEIGHT);

	const picture = canvas.getContext('2d');
	picture.fillStyle = COLORS.picture;
	picture.fillRect(0, 0, canvas.width, canvas.height);
	picture.imageSmoothingQuality = 'high';
	picture.font = LABEL_FONT;
	picture.textAlign = 'center';
	picture.textBaseline = 'middle';

	const results = [];

	const add_item = async (item, index) => {
		const reference = get_reference(item);
		const result = { number: index + 1, ...reference, ok: true };
		const x = (index % columns) * size;
		const y = Math.floor(index / columns) * (size + LABEL_HEIGHT);
		let name = String(Object.values(reference)[0]);

		context.on_progress({ message: name, current: index + 1, total: items.length });

		await recorder.record(async record => {
			try {
				const drawn = await draw_item(item, shown_size);
				const { image } = drawn;
				const scale = shown_size / Math.max(image.width, image.height);
				const [width, height] = [image.width, image.height].map(length => Math.max(1, Math.round(length * scale)));
				const area = [x + Math.round((size - width) / 2), y + Math.round((size - height) / 2), width, height];

				draw_checkers(picture, ...area);
				picture.drawImage(image, ...area);
				Object.assign(result, drawn.details);
				name = drawn.name;
			} catch (e) {
				if (!(e instanceof ApiError))
					log.write('Failed to draw %s: %s', name, e.stack);

				result.ok = false;
				result.error = ApiError.from(e);
			}

			if (record.warnings.length > 0)
				result.warnings = record.warnings;
		});

		const label = shorten(result.number + '. ' + name, text => picture.measureText(text).width <= size - 2 * GAP);
		picture.fillStyle = result.ok ? COLORS.label : COLORS.failed;
		picture.fillText(label, x + size / 2, y + size + LABEL_HEIGHT / 2);
		results.push(result);
	};

	for (const [index, item] of items.entries()) {
		if (context.signal?.aborted)
			break;

		await add_item(item, index);
	}

	const failed = results.filter(result => !result.ok).length;
	const report = { failed, is_cancelled: context.signal?.aborted ?? false, results };

	// callers get this as an actual image, see mcp/src/main.rs.
	if (failed < results.length)
		report.image = { type: 'image/jpeg', data: encode_picture(quality => canvas.toDataURL('image/jpeg', quality).split(',')[1]) };

	return report;
};

module.exports = { MAX_ITEMS, get_gl_context, get_picture_context, get_layout, shorten, encode_picture, draw_positions, draw_m2, create_picture };
