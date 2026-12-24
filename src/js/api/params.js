/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const ApiError = require('./api-error');

const TYPES = {
	string: { label: 'text', test: value => typeof value === 'string' },
	number: { label: 'a number', test: value => Number.isFinite(value) },
	integer: { label: 'a whole number', test: value => Number.isSafeInteger(value) },
	boolean: { label: 'true or false', test: value => typeof value === 'boolean' },
	array: { label: 'a list', test: value => Array.isArray(value) },
	object: { label: 'an object', test: value => value !== null && typeof value === 'object' && !Array.isArray(value) }
};

/**
 * Check parameters against a schema, which is a subset of JSON Schema: type, enum, default,
 * minimum, maximum, minLength, minItems, maxItems, items, properties and required. Unlike in
 * JSON Schema, properties which are not listed are never allowed, as they are most likely
 * mistakes. Null is the same as leaving something out.
 * @param {object} schema
 * @param {any} value
 * @param {string} [name] - What to call the value in errors
 * @returns {any} a copy of the value which includes defaults
 */
const validate = (schema, value, name = '') => {
	const fail = message => {
		throw new ApiError('INVALID', (name || 'params') + ' ' + message);
	};

	const types = [schema.type].flat();
	const type = types.find(type => TYPES[type].test(value));
	if (type === undefined)
		fail('has to be ' + types.map(type => TYPES[type].label).join(' or '));

	if (schema.enum) {
		const match = schema.enum.find(option => option.toLowerCase() === value.toLowerCase());
		return match ?? fail('has to be one of ' + schema.enum.join(', '));
	}

	if (value < schema.minimum || value > schema.maximum)
		fail('has to be ' + (value < schema.minimum ? 'at least ' + schema.minimum : 'at most ' + schema.maximum));

	if (type === 'string' && value.trim().length < schema.minLength)
		fail('must not be empty');

	if (type === 'array') {
		if (value.length < schema.minItems || value.length > schema.maxItems)
			fail('has a length of ' + value.length + ', which has to be ' + (value.length < schema.minItems ? 'at least ' + schema.minItems : 'at most ' + schema.maxItems));

		return value.map((item, index) => validate(schema.items, item, name + '[' + index + ']'));
	}

	if (type === 'object') {
		const properties = schema.properties ?? {};
		const get_name = key => name ? name + '.' + key : key;

		const unknown = Object.keys(value).find(key => !Object.hasOwn(properties, key));
		if (unknown !== undefined)
			throw new ApiError('INVALID', 'There is no parameter ' + get_name(unknown) + ', only ' + (Object.keys(properties).map(get_name).join(', ') || 'calls without any'));

		const result = {};
		for (const [key, property] of Object.entries(properties)) {
			const entry = value[key] ?? property.default;
			if (entry !== undefined)
				result[key] = validate(property, entry, get_name(key));
			else if (schema.required?.includes(key))
				throw new ApiError('INVALID', get_name(key) + ' is required');
		}

		return result;
	}

	return value;
};

/** Parameters of everything that returns a part of a longer list. */
const get_page_params = (limit, maximum) => ({
	limit: { type: 'integer', minimum: 1, maximum, default: limit, description: 'How many to return at most.' },
	offset: { type: 'integer', minimum: 0, default: 0, description: 'How many to skip, for getting further ones.' }
});

module.exports = { validate, get_page_params };
