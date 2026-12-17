/**
 * Helpers for reading mongod's log output.
 *
 * Since MongoDB 4.4, mongod writes one JSON object per line ("structured
 * logging"). Every message has a stable numeric `id`, so we match on ids
 * instead of on English text that could change between releases.
 * See https://www.mongodb.com/docs/manual/reference/log-messages/
 */

/** The fields of a mongod log line that this package uses. */
export interface MongodLogEntry {
	/** Severity: F (fatal), E (error), W (warning), I (info), D1-D5 (debug). */
	s?: string;
	/** Component, e.g. NETWORK, STORAGE, CONTROL. */
	c?: string;
	/** Stable message id. */
	id?: number;
	/** Human-readable message. */
	msg?: string;
	/** Extra details for the message. */
	attr?: Record<string, unknown>;
}

/** Log id of "Waiting for connections": mongod is ready to accept clients. */
export const LOG_ID_WAITING_FOR_CONNECTIONS = 23016;

/**
 * Parses one line of mongod output.
 * Returns `undefined` for lines that are not JSON (older versions, or text
 * printed before logging starts, such as command line errors).
 */
export function parseLogLine(line: string): MongodLogEntry | undefined {
	const trimmed = line.trim();
	if (!trimmed.startsWith('{')) return undefined;
	try {
		const value: unknown = JSON.parse(trimmed);
		return typeof value === 'object' && value !== null
			? (value as MongodLogEntry)
			: undefined;
	} catch {
		return undefined;
	}
}

/** True when mongod reports that it is listening for client connections. */
export function isReadyLine(entry: MongodLogEntry | undefined): boolean {
	return entry?.id === LOG_ID_WAITING_FOR_CONNECTIONS;
}

/**
 * True when mongod failed because the port is taken.
 * mongod exits with code 48 in that case; we also check the log text so the
 * test works on every platform.
 */
export function isAddressInUse(
	exitCode: number | null,
	logLines: string[],
): boolean {
	return (
		exitCode === 48 ||
		logLines.some((line) => /address already in use/i.test(line))
	);
}

/**
 * Keeps only the last `size` lines it is given. mongod can be chatty, so we
 * never hold its whole output in memory, only enough to explain a failure.
 */
export class LineBuffer {
	private readonly lines: string[] = [];

	constructor(private readonly size = 30) {}

	push(line: string): void {
		this.lines.push(line);
		if (this.lines.length > this.size) this.lines.shift();
	}

	toArray(): string[] {
		return [...this.lines];
	}
}
