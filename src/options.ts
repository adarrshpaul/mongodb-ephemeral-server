/**
 * Options for {@link MongoEphemeralServer} and how their defaults are worked
 * out. Kept apart from the server class so the rules are easy to read and to
 * unit test without starting mongod.
 */

/** Storage engines this package knows how to start. */
export type StorageEngine = 'wiredTiger' | 'inMemory';

export interface MongoEphemeralServerOptions {
	/**
	 * Path to the `mongod` executable.
	 *
	 * Default: the `MONGOD_BINARY` environment variable if set, otherwise
	 * `mongod` from your `PATH`. On Windows this is usually something like
	 * `C:\Program Files\MongoDB\Server\8.0\bin\mongod.exe`.
	 */
	binary?: string;

	/**
	 * TCP port for mongod. Default: a free port picked by the OS, so many
	 * servers (for example one per test file) can run side by side.
	 */
	port?: number;

	/** Address mongod listens on. Default: `127.0.0.1` (this machine only). */
	ip?: string;

	/**
	 * Folder for the database files.
	 *
	 * Default: a new temporary folder that is deleted again by `stop()`.
	 * If you pass your own folder it is created when missing, and it is never
	 * deleted by this package.
	 */
	dbPath?: string;

	/**
	 * Storage engine. Default: `wiredTiger`, the normal MongoDB engine, writing
	 * to the temporary `dbPath`.
	 *
	 * `inMemory` keeps everything in RAM, but it only exists in MongoDB
	 * Enterprise. The old `ephemeralForTest` engine was removed in MongoDB 7.0,
	 * so it is not offered.
	 */
	storageEngine?: StorageEngine;

	/**
	 * Database name used by `uri` and by `getUri()` when no name is given.
	 * Default: `test`.
	 */
	dbName?: string;

	/**
	 * Extra command line arguments for mongod, added after the ones this
	 * package sets. Example: `['--setParameter', 'enableTestCommands=1']`.
	 */
	args?: string[];

	/** How long to wait for mongod to accept connections. Default: 30 000 ms. */
	startupTimeoutMs?: number;

	/**
	 * How long `stop()` waits for a clean shutdown before it force-kills
	 * mongod. Default: 10 000 ms.
	 */
	stopTimeoutMs?: number;

	/**
	 * Also write mongod's log to this file. mongod's own `--logpath` flag is
	 * not supported, because this package reads the log to know when mongod
	 * is ready.
	 */
	logPath?: string;

	/** Called with every log line mongod prints. Handy for debugging. */
	onLog?: (line: string) => void;
}

/** Options after defaults are applied. `port` and `dbPath` may still be open. */
export interface ResolvedOptions {
	binary: string;
	port: number | undefined;
	ip: string;
	dbPath: string | undefined;
	storageEngine: StorageEngine;
	dbName: string;
	args: string[];
	startupTimeoutMs: number;
	stopTimeoutMs: number;
	logPath: string | undefined;
	onLog: ((line: string) => void) | undefined;
}

export const DEFAULT_STARTUP_TIMEOUT_MS = 30_000;
export const DEFAULT_STOP_TIMEOUT_MS = 10_000;

/**
 * WiredTiger normally takes about half of the machine's RAM for its cache.
 * Test databases are tiny, and several may run at once, so we start with a
 * small cache unless you set one yourself.
 */
export const DEFAULT_WIREDTIGER_CACHE_GB = '0.25';

/** Flags this package manages itself, which must not appear in `args`. */
const MANAGED_FLAGS = ['--port', '--dbpath', '--bind_ip', '--storageEngine'];

/** Fills in defaults and checks the options for mistakes. */
export function resolveOptions(
	options: MongoEphemeralServerOptions = {},
	env: NodeJS.ProcessEnv = process.env,
): ResolvedOptions {
	const args = options.args ?? [];

	for (const arg of args) {
		const flag = arg.split('=')[0] ?? arg;
		if (MANAGED_FLAGS.includes(flag)) {
			throw new TypeError(
				`Do not pass ${flag} in "args". Use the matching option instead (port, dbPath, ip, storageEngine).`,
			);
		}
		if (flag === '--logpath' || flag === '--syslog') {
			throw new TypeError(
				`Do not pass ${flag} in "args": this package reads mongod's log to know when it is ready. Use the "logPath" or "onLog" option instead.`,
			);
		}
	}

	if (
		options.port !== undefined &&
		(!Number.isInteger(options.port) ||
			options.port < 1 ||
			options.port > 65_535)
	) {
		throw new RangeError(
			`"port" must be a whole number from 1 to 65535, got ${options.port}`,
		);
	}

	const storageEngine = options.storageEngine ?? 'wiredTiger';
	if (storageEngine !== 'wiredTiger' && storageEngine !== 'inMemory') {
		throw new TypeError(
			`"storageEngine" must be "wiredTiger" or "inMemory", got "${String(storageEngine)}"`,
		);
	}

	return {
		binary: options.binary ?? (env.MONGOD_BINARY || 'mongod'),
		port: options.port,
		ip: options.ip ?? '127.0.0.1',
		dbPath: options.dbPath,
		storageEngine,
		dbName: options.dbName ?? 'test',
		args,
		startupTimeoutMs: options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS,
		stopTimeoutMs: options.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS,
		logPath: options.logPath,
		onLog: options.onLog,
	};
}

/**
 * Builds the mongod command line.
 *
 * - `--bind_ip` keeps the server private to this machine by default.
 * - mongod logs JSON to stdout when no `--logpath` is given, which is how we
 *   see "Waiting for connections".
 * - The WiredTiger cache is kept small unless `args` already sets it. For
 *   inMemory, set `--inMemorySizeGB` in `args` if you need a limit.
 */
export function buildArgs(
	options: ResolvedOptions,
	port: number,
	dbPath: string,
): string[] {
	const args = [
		'--port',
		String(port),
		'--dbpath',
		dbPath,
		'--bind_ip',
		options.ip,
		'--storageEngine',
		options.storageEngine,
	];

	// Only for WiredTiger: MongoDB Community does not know --inMemorySizeGB,
	// and passing it would hide the clearer "unknown storage engine" error.
	const setsCache = options.args.some((arg) =>
		arg.startsWith('--wiredTigerCacheSizeGB'),
	);
	if (options.storageEngine === 'wiredTiger' && !setsCache) {
		args.push('--wiredTigerCacheSizeGB', DEFAULT_WIREDTIGER_CACHE_GB);
	}

	return [...args, ...options.args];
}
