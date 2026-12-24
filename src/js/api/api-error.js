/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const { EncryptionError } = require('../casc/blte-reader');

/**
 * A problem which the caller can do something about. Codes are part of the API, so
 * keep them as they are:
 *
 * - INVALID: a parameter does not have a valid value.
 * - NOT_FOUND: there is nothing with this name or ID, details can contain suggestions.
 * - AMBIGUOUS: there are several with this name, details contain the candidates.
 * - NO_GAME: a game has to be opened first.
 * - ALREADY_OPEN: another game is open, which cannot be changed without a restart.
 * - BUSY: the application is doing something else.
 * - DISABLED: the user has turned off access for other programs.
 * - ENCRYPTED: the key for this file has not been released.
 * - GPU_REQUIRED: this needs WebGL, which is only available inside of the application.
 * - NO_BLENDER: there is no supported version of Blender.
 * - FAILED: anything else, the runtime log has more information.
 */
class ApiError extends Error {
	/**
	 * @param {string} code
	 * @param {string} message
	 * @param {object} [details]
	 */
	constructor(code, message, details = {}) {
		super(message);
		this.name = 'ApiError';
		this.code = code;
		this.details = details;
	}

	/**
	 * Get an ApiError for any error.
	 * @param {Error} error
	 * @returns {ApiError}
	 */
	static from(error) {
		if (error instanceof ApiError)
			return error;

		if (error instanceof EncryptionError)
			return new ApiError('ENCRYPTED', 'This is encrypted with a key that has not been released (' + error.key + ')', { key: error.key });

		return new ApiError('FAILED', error.message);
	}

	toJSON() {
		return { code: this.code, message: this.message, ...this.details };
	}
}

module.exports = ApiError;
