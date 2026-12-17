import { readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { MongoClient } from 'mongodb';
import { afterEach, describe, expect, it } from 'vitest';
import {
	MongodStartError,
	MongodTimeoutError,
	MongoEphemeralError,
	MongoEphemeralServer,
} from '../src/index.js';
import { getFreePort } from '../src/port.js';
import {
	existsSync,
	hasMongod,
	isAlive,
	isEnterprise,
	mongodBinary,
} from './helpers.js';

/** Every server a test starts, so afterEach can stop it even if the test fails. */
const started: MongoEphemeralServer[] = [];
function track(server: MongoEphemeralServer): MongoEphemeralServer {
	started.push(server);
	return server;
}
afterEach(async () => {
	await Promise.all(started.splice(0).map((server) => server.stop()));
});

/** Temp folders this package created and has not deleted (should stay empty). */
function leftoverTempFolders(): string[] {
	return readdirSync(tmpdir()).filter((name) =>
		name.startsWith('mongodb-ephemeral-server-'),
	);
}

describe('MongoEphemeralServer before start', () => {
	it('throws a clear error when you read the uri too early', () => {
		const server = new MongoEphemeralServer();
		expect(server.state).toBe('stopped');
		expect(server.running).toBe(false);
		expect(() => server.uri).toThrow(MongoEphemeralError);
		expect(() => server.port).toThrow(/start\(\)/);
	});

	it('stop() before start() does nothing', async () => {
		await expect(new MongoEphemeralServer().stop()).resolves.toBeUndefined();
	});

	it('rejects when mongod cannot be found, and says how to fix it', async () => {
		const before = leftoverTempFolders();
		const server = new MongoEphemeralServer({
			binary: '/no/such/folder/mongod',
		});
		const error = await server.start().catch((e: unknown) => e);
		expect(error).toBeInstanceOf(MongodStartError);
		expect((error as Error).message).toMatch(/MONGOD_BINARY/);
		expect(server.state).toBe('stopped');
		expect(leftoverTempFolders()).toEqual(before);
	});
});

describe.skipIf(!hasMongod)('MongoEphemeralServer with a real mongod', () => {
	const binary = mongodBinary;

	it('starts, stores data, and cleans up on stop', async () => {
		const server = track(new MongoEphemeralServer({ binary }));
		await server.start();

		expect(server.running).toBe(true);
		expect(server.state).toBe('running');
		expect(server.uri).toBe(`mongodb://127.0.0.1:${server.port}/test`);
		expect(server.getUri('users')).toBe(
			`mongodb://127.0.0.1:${server.port}/users`,
		);
		const dbPath = server.dbPath;
		expect(basename(dbPath)).toMatch(/^mongodb-ephemeral-server-/);
		expect(server.pid).toBeTypeOf('number');
		const pid = server.pid as number;

		// It is a real MongoDB: write and read back a document.
		const client = await MongoClient.connect(server.getUri('users'));
		try {
			await client.db().collection('people').insertOne({ name: 'Ada' });
			const found = await client.db().collection('people').findOne({});
			expect(found?.name).toBe('Ada');
		} finally {
			await client.close();
		}

		await server.stop();
		expect(server.state).toBe('stopped');
		expect(server.running).toBe(false);
		expect(isAlive(pid)).toBe(false);
		expect(existsSync(dbPath)).toBe(false);
	});

	it('MongoEphemeralServer.start() creates and starts in one step', async () => {
		const server = track(await MongoEphemeralServer.start({ binary }));
		expect(server.running).toBe(true);
	});

	it('supports `await using` for automatic cleanup', async () => {
		let dbPath = '';
		{
			await using server = await MongoEphemeralServer.start({ binary });
			dbPath = server.dbPath;
			expect(existsSync(dbPath)).toBe(true);
		}
		expect(existsSync(dbPath)).toBe(false);
	});

	it('runs several servers side by side with separate data', async () => {
		const [a, b] = await Promise.all([
			MongoEphemeralServer.start({ binary }).then(track),
			MongoEphemeralServer.start({ binary }).then(track),
		]);
		expect(a.port).not.toBe(b.port);
		expect(a.dbPath).not.toBe(b.dbPath);

		const clientA = await MongoClient.connect(a.uri);
		const clientB = await MongoClient.connect(b.uri);
		try {
			await clientA.db().collection('things').insertOne({ from: 'a' });
			expect(await clientB.db().collection('things').countDocuments()).toBe(0);
		} finally {
			await Promise.all([clientA.close(), clientB.close()]);
		}
	});

	it('refuses a second start() while running', async () => {
		const server = track(await MongoEphemeralServer.start({ binary }));
		await expect(server.start()).rejects.toThrow(/running/);
	});

	it('can be started again after stop()', async () => {
		const server = track(new MongoEphemeralServer({ binary }));
		await server.start();
		await server.stop();
		await server.start();
		expect(server.running).toBe(true);
	});

	it('handles stop() being called twice at once', async () => {
		const server = track(await MongoEphemeralServer.start({ binary }));
		await Promise.all([server.stop(), server.stop()]);
		expect(server.state).toBe('stopped');
	});

	it('keeps a dbPath you give it, and leaves its files', async () => {
		const parent = await mkdtemp(join(tmpdir(), 'mes-test-'));
		const dbPath = join(parent, 'data');
		try {
			const server = track(
				await MongoEphemeralServer.start({ binary, dbPath }),
			);
			expect(server.dbPath).toBe(dbPath);
			await server.stop();
			expect((await stat(dbPath)).isDirectory()).toBe(true);
		} finally {
			await rm(parent, { recursive: true, force: true });
		}
	});

	it('uses the port you ask for', async () => {
		const port = await getFreePort();
		const server = track(await MongoEphemeralServer.start({ binary, port }));
		expect(server.port).toBe(port);
	});

	it('rejects with a clear message when the chosen port is taken', async () => {
		const blocker: Server = createServer();
		await new Promise<void>((resolve) =>
			blocker.listen({ port: 0, host: '127.0.0.1' }, resolve),
		);
		const address = blocker.address();
		const port = typeof address === 'object' && address ? address.port : 0;
		try {
			const before = leftoverTempFolders();
			const error = await new MongoEphemeralServer({ binary, port })
				.start()
				.catch((e: unknown) => e);
			expect(error).toBeInstanceOf(MongodStartError);
			expect((error as Error).message).toMatch(/already in use/i);
			expect((error as MongodStartError).logTail.length).toBeGreaterThan(0);
			expect(leftoverTempFolders()).toEqual(before);
		} finally {
			await new Promise((resolve) => blocker.close(resolve));
		}
	});

	it('passes mongod errors through, with its log lines', async () => {
		const error = await new MongoEphemeralServer({
			binary,
			args: ['--notARealOption'],
		})
			.start()
			.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(MongodStartError);
		expect((error as MongodStartError).exitCode).not.toBe(0);
		expect((error as Error).message).toMatch(/notARealOption/);
	});

	it.skipIf(isEnterprise())(
		'explains that inMemory needs MongoDB Enterprise',
		async () => {
			const error = await new MongoEphemeralServer({
				binary,
				storageEngine: 'inMemory',
			})
				.start()
				.catch((e: unknown) => e);
			expect(error).toBeInstanceOf(MongodStartError);
			expect((error as Error).message).toMatch(/Enterprise/);
		},
	);

	it('times out, kills mongod and cleans up', async () => {
		const before = leftoverTempFolders();
		const server = new MongoEphemeralServer({ binary, startupTimeoutMs: 1 });
		const error = await server.start().catch((e: unknown) => e);
		expect(error).toBeInstanceOf(MongodTimeoutError);
		expect(server.state).toBe('stopped');
		expect(server.pid).toBeUndefined();
		expect(leftoverTempFolders()).toEqual(before);
	});

	it('sends log lines to onLog and to logPath', async () => {
		const folder = await mkdtemp(join(tmpdir(), 'mes-log-'));
		const logPath = join(folder, 'mongod.log');
		const lines: string[] = [];
		try {
			const server = track(
				await MongoEphemeralServer.start({
					binary,
					logPath,
					onLog: (line) => lines.push(line),
				}),
			);
			await server.stop();
			expect(lines.some((line) => line.includes('23016'))).toBe(true);
			expect(readFileSync(logPath, 'utf8')).toContain(
				'Waiting for connections',
			);
		} finally {
			await rm(folder, { recursive: true, force: true });
		}
	});

	it('reports running=false if mongod dies on its own, and stop() still cleans up', async () => {
		const server = track(await MongoEphemeralServer.start({ binary }));
		const dbPath = server.dbPath;
		process.kill(server.pid as number, 'SIGKILL');
		await expect.poll(() => server.running).toBe(false);
		await server.stop();
		expect(existsSync(dbPath)).toBe(false);
	});
});
