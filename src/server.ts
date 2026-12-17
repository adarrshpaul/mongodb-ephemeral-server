import { type ChildProcess, spawn } from 'node:child_process';
import { createWriteStream, rmSync, type WriteStream } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import {
	MongodStartError,
	MongodTimeoutError,
	MongoEphemeralError,
} from './errors.js';
import {
	isAddressInUse,
	isReadyLine,
	LineBuffer,
	parseLogLine,
} from './log.js';
import {
	buildArgs,
	type MongoEphemeralServerOptions,
	type ResolvedOptions,
	resolveOptions,
} from './options.js';
import { getFreePort } from './port.js';

/** Where a server is in its life. */
export type ServerState = 'stopped' | 'starting' | 'running' | 'stopping';

/** How many new ports to try when a free port is taken before mongod binds it. */
const PORT_RETRIES = 3;

/**
 * Servers that are still running. If the Node process exits without calling
 * `stop()` (a crashed test run, `process.exit()`), the `exit` hook below kills
 * their mongod and removes their temporary folders, so nothing is left behind.
 */
const liveServers = new Set<MongoEphemeralServer>();
let exitHookInstalled = false;

function installExitHook(): void {
	if (exitHookInstalled) return;
	exitHookInstalled = true;
	// Only synchronous work is possible in an 'exit' handler.
	process.on('exit', () => {
		for (const server of liveServers) server.killSync();
	});
}

/**
 * A throwaway MongoDB server for tests.
 *
 * It runs a real `mongod` on a free port with its own temporary data folder,
 * waits until mongod accepts connections, and removes everything again on
 * `stop()`.
 *
 * @example
 * ```ts
 * const server = await MongoEphemeralServer.start();
 * const client = await MongoClient.connect(server.uri);
 * // ... run tests ...
 * await client.close();
 * await server.stop();
 * ```
 */
export class MongoEphemeralServer {
	private readonly options: ResolvedOptions;
	private process: ChildProcess | undefined;
	private exitPromise: Promise<number | null> | undefined;
	private logFile: WriteStream | undefined;
	private currentPort: number | undefined;
	private currentDbPath: string | undefined;
	/** True when we made the data folder, so we may delete it. */
	private ownsDbPath = false;
	private currentState: ServerState = 'stopped';

	constructor(options: MongoEphemeralServerOptions = {}) {
		this.options = resolveOptions(options);
	}

	/** Creates a server and starts it. Shortcut for `new` + `start()`. */
	static async start(
		options: MongoEphemeralServerOptions = {},
	): Promise<MongoEphemeralServer> {
		const server = new MongoEphemeralServer(options);
		await server.start();
		return server;
	}

	/** `stopped`, `starting`, `running` or `stopping`. */
	get state(): ServerState {
		return this.currentState;
	}

	/** True while mongod is up and accepting connections. */
	get running(): boolean {
		// mongod can also die on its own (crash, killed by someone else).
		const child = this.process;
		return (
			this.currentState === 'running' &&
			child !== undefined &&
			child.exitCode === null &&
			child.signalCode === null
		);
	}

	/** The port mongod listens on. Throws if the server is not running. */
	get port(): number {
		return this.requireRunning().port;
	}

	/** The address mongod listens on, `127.0.0.1` by default. */
	get ip(): string {
		return this.options.ip;
	}

	/** The folder holding the database files. Throws if not running. */
	get dbPath(): string {
		return this.requireRunning().dbPath;
	}

	/** Process id of mongod, or `undefined` when it is not running. */
	get pid(): number | undefined {
		return this.process?.pid;
	}

	/** Connection string for the default database (`dbName`, `test` by default). */
	get uri(): string {
		return this.getUri();
	}

	/**
	 * Connection string for a database on this server, for example
	 * `mongodb://127.0.0.1:41234/users`.
	 */
	getUri(dbName: string = this.options.dbName): string {
		const { port } = this.requireRunning();
		// An IPv6 address must be wrapped in brackets inside a URI.
		const host = this.options.ip.includes(':')
			? `[${this.options.ip}]`
			: this.options.ip;
		return `mongodb://${host}:${port}/${encodeURIComponent(dbName)}`;
	}

	/**
	 * Starts mongod and resolves once it accepts connections.
	 *
	 * Rejects with {@link MongodStartError} if mongod cannot be found, exits
	 * early or prints an error, and with {@link MongodTimeoutError} if it is
	 * not ready within `startupTimeoutMs`. After a failed start, everything
	 * this call created has been cleaned up again.
	 */
	async start(): Promise<void> {
		if (this.currentState !== 'stopped') {
			throw new MongoEphemeralError(
				`Cannot start: the server is ${this.currentState}. Call stop() first.`,
			);
		}
		this.currentState = 'starting';

		try {
			await this.prepareDbPath();
			if (this.options.logPath) {
				this.logFile = createWriteStream(this.options.logPath, { flags: 'a' });
			}

			// With a fixed port we try once. With a picked port, another program
			// may grab it first, so we try again with a fresh one.
			const attempts = this.options.port === undefined ? PORT_RETRIES : 1;
			for (let attempt = 1; ; attempt++) {
				const port = this.options.port ?? (await getFreePort(this.options.ip));
				try {
					await this.spawnAndWait(port);
					this.currentPort = port;
					break;
				} catch (error) {
					const retry =
						attempt < attempts &&
						error instanceof MongodStartError &&
						isAddressInUse(error.exitCode, error.logTail);
					if (!retry) throw error;
				}
			}

			this.currentState = 'running';
			liveServers.add(this);
			installExitHook();
		} catch (error) {
			await this.cleanup();
			throw error;
		}
	}

	/**
	 * Stops mongod and deletes the temporary data folder.
	 *
	 * mongod first gets SIGTERM so it can shut down cleanly. If it is still
	 * running after `stopTimeoutMs`, it is killed. Calling `stop()` on a server
	 * that is not running does nothing, so it is safe in `afterAll` hooks even
	 * when `start()` failed.
	 */
	async stop(): Promise<void> {
		if (this.currentState === 'stopped') return;
		if (this.currentState === 'stopping') {
			// Another stop() is already running; wait for the same process exit.
			await this.exitPromise;
			return;
		}
		this.currentState = 'stopping';
		const child = this.process;
		if (child && child.exitCode === null && child.signalCode === null) {
			child.kill('SIGTERM');
			const exited = await Promise.race([
				this.exitPromise?.then(() => true),
				delay(this.options.stopTimeoutMs).then(() => false),
			]);
			if (!exited) {
				child.kill('SIGKILL');
				await this.exitPromise;
			}
		}
		await this.cleanup();
	}

	/** Lets you write `await using server = await MongoEphemeralServer.start()`. */
	async [Symbol.asyncDispose](): Promise<void> {
		await this.stop();
	}

	/**
	 * Last-resort cleanup used when Node is exiting. Must be synchronous.
	 * @internal
	 */
	killSync(): void {
		this.process?.kill('SIGKILL');
		if (this.ownsDbPath && this.currentDbPath) {
			try {
				rmSync(this.currentDbPath, { recursive: true, force: true });
			} catch {
				// Nothing more we can do while the process is exiting.
			}
		}
	}

	private requireRunning(): { port: number; dbPath: string } {
		if (
			this.currentState !== 'running' ||
			this.currentPort === undefined ||
			this.currentDbPath === undefined
		) {
			throw new MongoEphemeralError(
				'The server is not running. Call and await start() first.',
			);
		}
		return { port: this.currentPort, dbPath: this.currentDbPath };
	}

	/** Uses the folder from the options, or makes a new temporary one. */
	private async prepareDbPath(): Promise<void> {
		if (this.options.dbPath) {
			await mkdir(this.options.dbPath, { recursive: true });
			this.currentDbPath = this.options.dbPath;
			this.ownsDbPath = false;
		} else {
			this.currentDbPath = await mkdtemp(
				join(tmpdir(), 'mongodb-ephemeral-server-'),
			);
			this.ownsDbPath = true;
		}
	}

	/**
	 * Runs mongod once and waits for one of three things:
	 * the "Waiting for connections" log line (success), the process exiting
	 * or failing to launch (error), or the startup timeout (error).
	 */
	private spawnAndWait(port: number): Promise<void> {
		const dbPath = this.currentDbPath as string;
		const args = buildArgs(this.options, port, dbPath);
		const tail = new LineBuffer();

		const child = spawn(this.options.binary, args, {
			stdio: ['ignore', 'pipe', 'pipe'],
			windowsHide: true,
		});
		this.process = child;

		// Resolves with the exit code once mongod has exited and its output is
		// fully read, however it ends. stop() waits on this. A launch error
		// (e.g. ENOENT) also counts. 'close' comes after 'exit' and after the
		// last log line, so we use it everywhere.
		this.exitPromise = new Promise((resolve) => {
			child.once('close', (code) => resolve(code));
			child.once('error', () => resolve(child.exitCode));
		});

		return new Promise<void>((resolve, reject) => {
			let settled = false;
			const finish = (error?: Error) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				if (error) {
					// Make sure a mongod that is still up does not outlive a failed start.
					child.kill('SIGKILL');
					reject(error);
				} else {
					resolve();
				}
			};

			const onLine = (line: string) => {
				tail.push(line);
				this.options.onLog?.(line);
				this.logFile?.write(`${line}\n`);
				if (!settled && isReadyLine(parseLogLine(line))) finish();
			};
			// stdout carries the JSON log; stderr carries early errors such as
			// "unrecognised option", printed before logging starts.
			createInterface({ input: child.stdout }).on('line', onLine);
			createInterface({ input: child.stderr }).on('line', onLine);

			child.once('error', (error: NodeJS.ErrnoException) => {
				const hint =
					error.code === 'ENOENT'
						? ` Is MongoDB installed? Set the "binary" option or the MONGOD_BINARY environment variable to the path of mongod.`
						: '';
				finish(
					new MongodStartError(
						`Could not run "${this.options.binary}": ${error.message}.${hint}`,
						{ cause: error },
					),
				);
			});

			child.once('close', (code, signal) => {
				const lines = tail.toArray();
				finish(
					new MongodStartError(
						`mongod exited before it was ready (${signal ? `signal ${signal}` : `exit code ${code}`}).${this.explain(lines, port)}`,
						{ exitCode: code, logTail: lines },
					),
				);
			});

			const timer = setTimeout(() => {
				finish(
					new MongodTimeoutError(
						`mongod did not accept connections within ${this.options.startupTimeoutMs} ms.`,
						{ logTail: tail.toArray() },
					),
				);
			}, this.options.startupTimeoutMs);
		});
	}

	/** Adds a plain-language hint for failures people commonly hit. */
	private explain(lines: string[], port: number): string {
		const text = lines.join('\n');
		if (/unknown storage engine/i.test(text)) {
			return this.options.storageEngine === 'inMemory'
				? ' The inMemory storage engine is only in MongoDB Enterprise. Use the default "wiredTiger" engine with MongoDB Community.'
				: ' This mongod does not support the requested storage engine.';
		}
		if (isAddressInUse(null, lines)) {
			return ` Port ${port} is already in use.${this.options.port === undefined ? '' : ' Leave "port" unset to get a free one.'}`;
		}
		return '';
	}

	/** Forgets the process and deletes the temporary folder, if we made it. */
	private async cleanup(): Promise<void> {
		liveServers.delete(this);
		// Wait for mongod to really exit before deleting its files.
		await this.exitPromise;
		const logFile = this.logFile;
		if (logFile) {
			await new Promise<void>((resolve) => logFile.end(resolve));
		}
		if (this.ownsDbPath && this.currentDbPath) {
			await rm(this.currentDbPath, {
				recursive: true,
				force: true,
				// Windows can hold file locks for a moment after mongod exits.
				maxRetries: 5,
				retryDelay: 100,
			});
		}
		this.process = undefined;
		this.exitPromise = undefined;
		this.logFile = undefined;
		this.currentPort = undefined;
		this.currentDbPath = undefined;
		this.ownsDbPath = false;
		this.currentState = 'stopped';
	}
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms).unref());
}
