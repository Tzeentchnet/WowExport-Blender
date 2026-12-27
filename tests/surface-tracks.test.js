/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { require_source } = require('./headless');

const SurfaceTracks = require_source('3D/SurfaceTracks');

const DUAL_CROSSFADE = 0x8012;
const KEEP_OPACITY = 0x40;

const get_track = (...values) => ({ globalSeq: 0xFFFF, interpolation: 1, timestamps: [values.map((_, i) => i * 1000)], values: [values] });

const get_tracks = is_animated => {
	const colors = [{ color: get_track([1, 0.5, 0]), alpha: get_track(0, 32767) }];
	const weights = [get_track(32767, 0), get_track(0, 32767), get_track(32767)];

	const m2 = {
		colors, textureWeights: weights, textureTransforms: [],
		transparencyLookup: [0, 1, 2], textureTransformsLookup: []
	};

	const surfaces = new SurfaceTracks();
	const get = surfaces.addModel({ m2, animations: [{ id: 0, variationIndex: 0, flags: 0 }], get_source: index => ({ colors, weights, index }) }, is_animated);

	return unit => {
		const get_values = index => index === undefined || index === null ? index : (surfaces.tracks[index].animations?.[0].values ?? surfaces.tracks[index].value);
		const { tint, opacity, glow, fades } = get({ flags: 0, shaderID: 0x10, textureCount: 1, colorIndex: 0xFFFF, textureWeightComboIndex: 0, ...unit });
		return { tint: get_values(tint), opacity: opacity?.map(get_values), glow: get_values(glow), fades: fades?.map(get_values) };
	};
};

test('surfaces fade with their color and first weight', () => {
	assert.deepEqual(get_tracks(true)({ colorIndex: 0 }), { tint: [1, 0.5, 0], opacity: [[0, 1], [1, 0]], glow: undefined, fades: undefined });
	assert.deepEqual(get_tracks(true)({ textureWeightComboIndex: 2 }), { tint: undefined, opacity: undefined, glow: undefined, fades: undefined });
	assert.equal(get_tracks(true)(undefined).tint, undefined);
});

test('surfaces with weights for their textures do not fade as a whole', () => {
	const get = get_tracks(true);
	assert.equal(get({ flags: KEEP_OPACITY }).opacity, undefined);
	assert.deepEqual(get({ flags: KEEP_OPACITY, colorIndex: 0 }).opacity, [[0, 1]]);

	// the second texture replaces the first, and the third is always at full strength.
	const clouds = { flags: KEEP_OPACITY, shaderID: DUAL_CROSSFADE, textureCount: 3 };
	assert.deepEqual(get(clouds), { tint: undefined, opacity: undefined, glow: undefined, fades: [[0, 1], null] });
});

test('without Stand, surfaces still look like in it', () => {
	const fade = { globalSeq: 0xFFFF, interpolation: 1, timestamps: [[0], [0]], values: [[16384], [32767]] };
	const m2 = { colors: [], textureWeights: [fade], textureTransforms: [], transparencyLookup: [0], textureTransformsLookup: [] };
	const get_source = index => ({ colors: [], weights: [fade], index });

	const get_opacity = still_source => {
		const surfaces = new SurfaceTracks();
		surfaces.addModel({ m2, animations: [{ id: 5, variationIndex: 0, flags: 0 }], get_source: () => get_source(1), still_source }, true)({ flags: 0, shaderID: 0x10, textureCount: 1, colorIndex: 0xFFFF, textureWeightComboIndex: 0 });
		return surfaces.tracks[0]?.value;
	};

	assert.ok(Math.abs(get_opacity(get_source(0)) - 0.5) < 1e-3);
	assert.equal(get_opacity(undefined), undefined);
});

test('without animations, textures are as they are at first and surfaces as visible as they get', () => {
	const get = get_tracks(false);
	assert.equal(get({ flags: KEEP_OPACITY, shaderID: DUAL_CROSSFADE, textureCount: 3 }).fades[0], 0);
	assert.equal(get({ colorIndex: 0 }).opacity, undefined);
});
