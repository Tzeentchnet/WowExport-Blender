/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */

// Retrieved from https://wowdev.wiki/M2#Attachments
const ATTACHMENT_NAMES = [
	'Shield',
	'HandRight',
	'HandLeft',
	'ElbowRight',
	'ElbowLeft',
	'ShoulderRight',
	'ShoulderLeft',
	'KneeRight',
	'KneeLeft',
	'HipRight',
	'HipLeft',
	'Helm',
	'Back',
	'ShoulderFlapRight',
	'ShoulderFlapLeft',
	'ChestBloodFront',
	'ChestBloodBack',
	'Breath',
	'PlayerName',
	'Base',
	'Head',
	'SpellLeftHand',
	'SpellRightHand',
	'Special1',
	'Special2',
	'Special3',
	'SheathMainHand',
	'SheathOffHand',
	'SheathShield',
	'PlayerNameMounted',
	'LargeWeaponLeft',
	'LargeWeaponRight',
	'HipWeaponLeft',
	'HipWeaponRight',
	'Chest',
	'HandArrow',
	'Bullet',
	'SpellHandOmni',
	'SpellHandDirected',
	'VehicleSeat1',
	'VehicleSeat2',
	'VehicleSeat3',
	'VehicleSeat4',
	'VehicleSeat5',
	'VehicleSeat6',
	'VehicleSeat7',
	'VehicleSeat8',
	'LeftFoot',
	'RightFoot',
	'ShieldNoGlove',
	'SpineLow',
	'AlteredShoulderR',
	'AlteredShoulderL',
	'BeltBuckle',
	'SheathCrossbow',
	'HeadTop',
	'VirtualSpellDirected',
	'Backpack'
];

/**
 * Get the name of an attachment point. These are for characters and creatures, other models
 * use the same IDs differently. For example, 0 to 4 are where weapons have visual effects.
 * @param {number} id
 * @returns {string}
 */
const get_attachment_name = (id) => 'attach_' + (ATTACHMENT_NAMES[id] ?? id);

module.exports = { get_attachment_name };
