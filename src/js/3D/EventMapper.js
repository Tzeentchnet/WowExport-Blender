/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// Based on https://wowdev.wiki/M2#Events
const EVENT_NAMES = {
	$ALT: 'Swap Display',
	$BTH: 'Breath',
	$BWP: 'Pull Bow',
	$BWR: 'Release Bow',
	$CAH: 'Attack Hit',
	$CCH: 'Fishing Line',
	$CPP: 'Parry or Dodge',
	$CSD: 'Emote Sound',
	$CSL: 'Release Missile Left',
	$CSR: 'Release Missile Right',
	$CSS: 'Weapon Swing',
	$CST: 'Release Missile',
	$DSL: 'Looping Sound',
	$DSO: 'Sound',
	$DTH: 'Death Impact',
	$ESD: 'Emote State Sound',
	$FDX: 'Stand Sound',
	$FSD: 'Footstep',
	$HIT: 'Wound',
	$SCD: 'Cast Sound',
	$SHK: 'Camera Shake',
	$SHL: 'Sheathe Left',
	$SHR: 'Sheathe Right',
	$SND: 'Sound',
	$TRD: 'Spell Sound',
	$WNG: 'Wing Flap',
	$WTB: 'Weapon Trail Bottom',
	$WTT: 'Weapon Trail Top'
};

// these are followed by a number, or a letter for some of the fidget sounds.
const NUMBERED_EVENT_NAMES = {
	$AH: 'Custom Attack',
	$BL: 'Left Foot Backwards',
	$BR: 'Right Foot Backwards',
	$FD: 'Fidget Sound',
	$FL: 'Left Foot',
	$FR: 'Right Foot',
	$RL: 'Left Foot Running',
	$RR: 'Right Foot Running',
	$SL: 'Left Foot Stopping',
	$SR: 'Right Foot Stopping',
	$VG: 'Vehicle Grab'
};

/**
 * Get the label for an animation event, which always ends with its ID.
 * @param {string} id - For example $FSD.
 * @returns {string}
 */
const get_event_name = (id) => {
	const name = EVENT_NAMES[id] ?? NUMBERED_EVENT_NAMES[id.substring(0, 3)];
	return name ? name + ' ' + id : id;
};

module.exports = { get_event_name };
