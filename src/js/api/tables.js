/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const core = require('../core');
const dbd_manifest = require('../casc/dbd-manifest');
const FieldType = require('../db/FieldType');
const WDCReader = require('../db/WDCReader');
const data_exporter = require('../ui/data-exporter');
const ApiError = require('./api-error');
const { get_page_params } = require('./params');
const { search, suggest, get_page, format_float } = require('./search');
const { get_game } = require('./game');
const { FOLDER_PARAM, OVERWRITE_PARAM, export_items } = require('./export-session');

const TYPE_NAMES = new Map([
	[FieldType.String, 'text'],
	[FieldType.Float, 'float'],
	[FieldType.Int8, 'int8'],
	[FieldType.UInt8, 'uint8'],
	[FieldType.Int16, 'int16'],
	[FieldType.UInt16, 'uint16'],
	[FieldType.Int32, 'int32'],
	[FieldType.UInt32, 'uint32'],
	[FieldType.Int64, 'int64'],
	[FieldType.UInt64, 'uint64'],
	[FieldType.Relation, 'uint32'],
	[FieldType.NonInlineID, 'uint32']
]);

const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;

const OPERATORS = {
	'=': (value, wanted) => compare(value, wanted) === 0,
	'!=': (value, wanted) => compare(value, wanted) !== 0,
	'<': (value, wanted) => value < wanted,
	'<=': (value, wanted) => value <= wanted,
	'>': (value, wanted) => value > wanted,
	'>=': (value, wanted) => value >= wanted,
	'contains': (value, wanted) => String(value).includes(wanted),
	'in': (value, wanted) => wanted.some(entry => compare(value, entry) === 0)
};

const TABLE_PARAM = { type: 'string', minLength: 1, description: 'Name of a data table, such as CreatureDisplayInfo. See list_tables.' };
const COLUMNS_PARAM = { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 }, description: 'Names of the columns to include, all of them if left out.' };
const WHERE_PARAM = {
	type: 'array',
	description: 'Conditions which all have to be met. For columns with several values, one of these has to meet it, or all of them for !=. Text is compared without regard to case.',
	items: {
		type: 'object',
		properties: {
			column: { type: 'string', minLength: 1 },
			op: { type: 'string', enum: Object.keys(OPERATORS), default: '=' },
			value: { type: ['string', 'number', 'array'], items: { type: ['string', 'number'] }, description: 'A list for the operator in. Use text for numbers with more than 15 digits.' }
		},
		required: ['column', 'value']
	}
};

/**
 * @typedef {object} Table
 * @property {string} name
 * @property {number} file_data_id
 * @property {WDCReader} reader
 * @property {string[]} columns
 * @property {object[]|null} rows
 */

// the last table that was used, as there are often several queries for the same one.
let last_table = null;

const get_table_names = () => {
	const casc = get_game();
	return dbd_manifest.getAllTableNames().filter(name => casc.fileExists(dbd_manifest.getByTableName(name)));
};

/**
 * Open a data table, which does not read its rows yet.
 * @param {string} name
 * @returns {Promise<Table>}
 */
const open_table = async (name) => {
	const casc = get_game();
	await dbd_manifest.prepareManifest();

	const names = get_table_names();
	const table_name = names.find(entry => entry.toLowerCase() === name.trim().toLowerCase());

	if (table_name === undefined) {
		const suggestions = suggest(names, name);
		throw new ApiError('NOT_FOUND', 'There is no table ' + name + ' in this version of the game.', suggestions.length > 0 ? { suggestions } : {});
	}

	if (last_table?.casc === casc && last_table.name === table_name && last_table.locale === casc.locale)
		return last_table;

	const reader = new WDCReader('DBFilesClient/' + table_name + '.db2');
	await reader.parse();

	// the ID is not always the first column.
	const columns = [...reader.schema.keys()];
	const id_index = columns.findIndex(column => column.toUpperCase() === 'ID');
	if (id_index > 0)
		columns.unshift(...columns.splice(id_index, 1));

	last_table = { casc, locale: casc.locale, name: table_name, file_data_id: dbd_manifest.getByTableName(table_name), reader, columns, rows: null };
	return last_table;
};

const get_rows = (table) => {
	table.rows ??= [...table.reader.getAllRows().values()];
	return table.rows;
};

const get_type = (table, column) => [table.reader.schema.get(column)].flat()[0];

const find_column = (table, name) => {
	const column = table.columns.find(entry => entry.toLowerCase() === name.trim().toLowerCase());
	if (column === undefined)
		throw new ApiError('INVALID', table.name + ' has no column ' + name + '.', { columns: table.columns });

	return column;
};

/**
 * Get what a column refers to. Definitions are shared by all versions of the game, so some
 * refer to tables which this one does not have.
 * @param {string|undefined} reference - Such as Map::ID
 * @param {string[]} names - Tables of this version of the game
 * @returns {string|undefined}
 */
const get_reference = (reference, names) => {
	const [name, column] = reference?.split('::') ?? [];
	if (name === 'FileData')
		return 'file';

	return names.includes(name) ? name + '.' + column : undefined;
};

/**
 * Get a value from a query as it would be in a column.
 * @param {Table} table
 * @param {string} column
 * @param {string|number} value
 * @returns {string|number|bigint}
 */
const parse_value = (table, column, value) => {
	const type = get_type(table, column);
	if (type === FieldType.String)
		return String(value).toLowerCase();

	const number = typeof value === 'string' && value.trim().length === 0 ? NaN : Number(value);
	if (Number.isNaN(number))
		throw new ApiError('INVALID', 'The column ' + column + ' of ' + table.name + ' has numbers, which cannot be compared to "' + value + '".');

	if (type === FieldType.Float)
		return Math.fround(number);

	return Number.isInteger(number) ? BigInt(value) : number;
};

/**
 * Get a function which checks if a row meets all conditions.
 * @param {Table} table
 * @param {Array<{ column: string, op: string, value: any }>} conditions
 * @returns {function(object): boolean}
 */
const create_filter = (table, conditions) => {
	const checks = conditions.map(({ column: name, op, value }) => {
		const column = find_column(table, name);
		const is_text = get_type(table, column) === FieldType.String;

		if (Array.isArray(value) !== (op === 'in'))
			throw new ApiError('INVALID', 'The operator ' + op + ' needs ' + (op === 'in' ? 'a list of values.' : 'a single value.'));

		// numbers contain another one if they are the same, which is meant for columns with several.
		const wanted = op === 'in' ? value.map(entry => parse_value(table, column, entry)) : parse_value(table, column, value);
		const test = op === 'contains' && !is_text ? OPERATORS['='] : OPERATORS[op];
		const is_match = entry => test(is_text ? String(entry).toLowerCase() : entry, wanted);

		return row => {
			const entry = row[column];
			if (!Array.isArray(entry))
				return is_match(entry);

			return op === '!=' ? entry.every(is_match) : entry.some(is_match);
		};
	});

	return row => checks.every(check => check(row));
};

/**
 * Get a value the way it can be part of JSON.
 * @param {any} value
 * @param {Symbol} type
 * @returns {any}
 */
const format_value = (value, type) => {
	if (Array.isArray(value))
		return value.map(entry => format_value(entry, type));

	if (typeof value === 'bigint')
		return Number.isSafeInteger(Number(value)) ? Number(value) : value.toString();

	return type === FieldType.Float ? format_float(value) : value;
};

const sort_rows = (rows, column, is_descending) => {
	// columns with several values are sorted by the first of them.
	const get_value = row => [row[column]].flat()[0];
	rows.sort((a, b) => is_descending ? compare(get_value(b), get_value(a)) : compare(get_value(a), get_value(b)));
};

const get_encrypted_count = (table) => {
	return table.reader.sections.filter(section => section.isEncrypted).reduce((count, section) => count + section.header.recordCount, 0);
};

const get_encryption_note = (table) => {
	const count = get_encrypted_count(table);
	return count > 0 ? { warnings: [count + ' rows of this table are missing, as they are encrypted with a key that has not been released.'] } : {};
};

const list_tables = {
	title: 'List data tables',
	description: 'List the data tables (DB2) of the game, which contain everything from items and creatures to maps and spells.',
	params: {
		type: 'object',
		properties: {
			query: { type: 'string', default: '', description: 'Only list tables with these words in their name, such as "creature display".' },
			...get_page_params(100, 2000)
		}
	},

	run: async (params) => {
		get_game();
		await dbd_manifest.prepareManifest();

		const { total, items } = get_page(search(get_table_names(), params.query, name => name), params);
		return { total, tables: items };
	}
};

const describe_table = {
	title: 'Describe a data table',
	description: 'Get the columns of a data table, and which other tables they refer to. Those which refer to a file have its file data ID, see identify_files.',
	params: { type: 'object', properties: { table: TABLE_PARAM }, required: ['table'] },

	run: async (params) => {
		const table = await open_table(params.table);
		const names = get_table_names();

		return {
			table: table.name,
			file_data_id: table.file_data_id,
			rows: table.reader.size,
			columns: table.columns.map(name => {
				const [type, length] = [table.reader.schema.get(name)].flat();
				return { name, type: TYPE_NAMES.get(type), length, refers_to: get_reference(table.reader.references.get(name), names) };
			}),
			...get_encryption_note(table)
		};
	}
};

const query_table = {
	title: 'Query a data table',
	description: 'Get rows of a data table. Only ask for the columns which are needed, as some tables have a lot of them.',
	params: {
		type: 'object',
		properties: {
			table: TABLE_PARAM,
			columns: COLUMNS_PARAM,
			where: WHERE_PARAM,
			order_by: { type: 'string', minLength: 1, description: 'Column to sort by.' },
			is_descending: { type: 'boolean', default: false, description: 'Whether to start with the highest value of order_by.' },
			...get_page_params(20, 1000)
		},
		required: ['table']
	},

	run: async (params) => {
		const table = await open_table(params.table);
		const columns = params.columns?.map(name => find_column(table, name)) ?? table.columns;
		const order_by = params.order_by && find_column(table, params.order_by);

		const matches = get_rows(table).filter(create_filter(table, params.where ?? []));
		if (order_by !== undefined)
			sort_rows(matches, order_by, params.is_descending);

		const types = columns.map(column => get_type(table, column));
		const { total, items } = get_page(matches, params, row => Object.fromEntries(columns.map((column, index) => [column, format_value(row[column], types[index])])));
		return { table: table.name, total, rows: items, ...get_encryption_note(table) };
	}
};

const export_table = {
	title: 'Export a data table',
	changes: 'files',
	description: 'Export a data table to a file, optionally only some of its rows and columns.',
	params: {
		type: 'object',
		properties: {
			table: TABLE_PARAM,
			format: { type: 'string', enum: ['CSV', 'SQL', 'DB2'], description: 'DB2 is the file of the game, which always has everything.' },
			columns: COLUMNS_PARAM,
			where: WHERE_PARAM,
			create_table: { type: 'boolean', description: 'Whether SQL files also create the table. The setting of the user if left out.' },
			folder: FOLDER_PARAM,
			overwrite: OVERWRITE_PARAM
		},
		required: ['table', 'format']
	},

	run: async (params, context) => {
		if (params.format === 'DB2' && (params.columns || params.where))
			throw new ApiError('INVALID', 'columns and where cannot be used with the format DB2.');

		const table = await open_table(params.table);
		const columns = params.columns?.map(name => find_column(table, name)) ?? table.columns;
		const filter = create_filter(table, params.where ?? []);

		const { directory, is_cancelled, results } = await export_items(params, [table.name], name => ({ table: name }), context, async (name, { format, helper, export_paths, claim }) => {
			claim(name + '.' + format.toLowerCase());

			if (format === 'DB2') {
				await data_exporter.exportRawDB2(name, table.file_data_id, { helper, export_paths });
				return {};
			}

			const rows = get_rows(table).filter(filter).map(row => columns.map(column => row[column]));
			if (rows.length === 0)
				throw new ApiError('NOT_FOUND', 'No rows of ' + name + ' match the conditions, so nothing was exported.');

			if (format === 'CSV')
				await data_exporter.exportDataTable(columns, rows, name, { helper, export_paths });
			else
				await data_exporter.exportDataTableSQL(columns, rows, name, table.reader.schema, params.create_table ?? core.view.config.dataSQLCreateTable, { helper, export_paths });

			return { rows: rows.length };
		});

		const [result] = results;
		if (result?.error)
			throw result.error;

		return { directory, format: params.format, is_cancelled, ...result, ...get_encryption_note(table) };
	}
};

module.exports = { operations: { list_tables, describe_table, query_table, export_table } };
