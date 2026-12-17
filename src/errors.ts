/**
 * Error types thrown (as rejected promises) by this package.
 *
 * Every failure is reported through a rejected promise from `start()` or
 * `stop()`, never by throwing inside an event callback, so a test runner can
 * always catch it and print a useful message.
 */

/** Base class, so callers can catch every error from this package at once. */
export class MongoEphemeralError extends Error {
	override name = 'MongoEphemeralError';
}

/**
 * `mongod` could not be started, or exited before it accepted connections.
 *
 * `logTail` holds the last lines mongod printed. MongoDB writes the reason for
 * a failed start there (for example "Address already in use"), so it is
 * included in `message` too.
 */
export class MongodStartError extends MongoEphemeralError {
	override name = 'MongodStartError';
	/** Exit code of mongod, when it exited on its own. */
	readonly exitCode: number | null;
	/** The last lines mongod wrote to its log before it stopped. */
	readonly logTail: string[];

	constructor(
		message: string,
		options: {
			exitCode?: number | null;
			logTail?: string[];
			cause?: unknown;
		} = {},
	) {
		const tail = options.logTail ?? [];
		super(
			tail.length > 0
				? `${message}\n--- last mongod log lines ---\n${tail.join('\n')}`
				: message,
			{ cause: options.cause },
		);
		this.exitCode = options.exitCode ?? null;
		this.logTail = tail;
	}
}

/** `mongod` did not say it was ready within `startupTimeoutMs`. */
export class MongodTimeoutError extends MongodStartError {
	override name = 'MongodTimeoutError';
}
