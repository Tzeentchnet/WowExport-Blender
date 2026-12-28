/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { require_source } = require('./headless');

const GLContext = require_source('3D/gl/GLContext');
const GLTexture = require_source('3D/gl/GLTexture');

// remembers which texture each unit really has, like the graphics card.
const create_context = () => {
	const units = [];
	let active = 0;

	const gl = new Proxy({ TEXTURE0: 0 }, {
		get: (target, name) => {
			if (name in target)
				return target[name];

			if (name === 'activeTexture')
				return unit => active = unit;

			if (name === 'bindTexture')
				return (type, texture) => units[active] = texture;

			return typeof name === 'string' && /^[a-z]/.test(name) ? () => ({}) : name;
		}
	});

	return { units, ctx: new GLContext({ getContext: () => gl }) };
};

test('textures which are loaded later do not replace those of the last frame', () => {
	const { units, ctx } = create_context();
	const saddle = new GLTexture(ctx);
	const glow = new GLTexture(ctx);

	const draw = () => {
		saddle.bind(0);
		glow.bind(1);
		assert.equal(units[0], saddle.texture);
		assert.equal(units[1], glow.texture);
	};

	draw();

	const loaded_later = new GLTexture(ctx);
	loaded_later.set_rgba(new Uint8Array(4), 1, 1);
	draw();

	loaded_later.set_wrap('REPEAT', 'REPEAT');
	draw();
});
