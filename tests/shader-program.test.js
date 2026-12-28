/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { require_source } = require('./headless');

const ShaderProgram = require_source('3D/gl/ShaderProgram');

// with everything that shaders need to compile, and a list of what was set.
const create_program = () => {
	const calls = [];
	const gl = new Proxy({}, {
		get: (target, name) => {
			if (name === 'uniform1i')
				return (location, value) => calls.push([location, value]);

			if (name === 'getUniformLocation')
				return (program, uniform) => uniform === 'u_unused' ? null : uniform;

			return typeof name === 'string' && /^[a-z]/.test(name) ? () => ({}) : name;
		}
	});

	return { calls, program: new ShaderProgram({ gl, use_program() {} }, '', '') };
};

test('values of shaders are only set if they are different', () => {
	const { calls, program } = create_program();

	for (const value of [0, 0, 3, 3, 0])
		program.set_uniform_1i('u_blend_mode', value);

	program.set_uniform_1i('u_vertex_shader', 0);
	program.set_uniform_1i('u_unused', 1);
	assert.deepEqual(calls, [['u_blend_mode', 0], ['u_blend_mode', 3], ['u_blend_mode', 0], ['u_vertex_shader', 0]]);
});

test('values are set again after a shader was compiled again', () => {
	const { calls, program } = create_program();
	program.set_uniform_1i('u_blend_mode', 3);
	assert.equal(program.recompile('', ''), true);
	program.set_uniform_1i('u_blend_mode', 3);
	assert.equal(calls.length, 2);
});
