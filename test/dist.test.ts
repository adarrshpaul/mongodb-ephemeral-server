/**
 * Tests of the built package (dist/), run in a separate Node process the way
 * a user's project would load it: once with require() and once with import.
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
	distFolder,
	existsSync,
	hasDist,
	hasMongod,
	isAlive,
} from './helpers.js';

const dist = fileURLToPath(distFolder);

/** Runs a small script with Node and returns the JSON it prints last. */
function runNode(
	code: string,
	type: 'commonjs' | 'module',
): Record<string, unknown> {
	const result = spawnSync(
		process.execPath,
		[`--input-type=${type}`, '--eval', code],
		{ encoding: 'utf8', env: process.env, timeout: 60_000 },
	);
	if (result.status !== 0) {
		throw new Error(`node exited with ${result.status}:\n${result.stderr}`);
	}
	const lines = result.stdout.trim().split('\n');
	return JSON.parse(lines.at(-1) ?? '{}') as Record<string, unknown>;
}

describe.skipIf(!hasMongod || !hasDist)('built package', () => {
	it('works with require() (CommonJS)', () => {
		const out = runNode(
			`
			const { MongoEphemeralServer } = require(${JSON.stringify(`${dist}index.cjs`)});
			(async () => {
				const server = await MongoEphemeralServer.start();
				const uri = server.uri;
				await server.stop();
				console.log(JSON.stringify({ uri, state: server.state }));
			})();
			`,
			'commonjs',
		);
		expect(out.uri).toMatch(/^mongodb:\/\/127\.0\.0\.1:\d+\/test$/);
		expect(out.state).toBe('stopped');
	});

	it('works with import (ES modules)', () => {
		const out = runNode(
			`
			const { MongoEphemeralServer } = await import(${JSON.stringify(`${dist}index.mjs`)});
			const server = await MongoEphemeralServer.start();
			const port = server.port;
			await server.stop();
			console.log(JSON.stringify({ port }));
			`,
			'module',
		);
		expect(out.port).toBeTypeOf('number');
	});

	it('kills mongod and removes its folder if Node exits without stop()', async () => {
		const out = runNode(
			`
			const { MongoEphemeralServer } = await import(${JSON.stringify(`${dist}index.mjs`)});
			const server = await MongoEphemeralServer.start();
			console.log(JSON.stringify({ pid: server.pid, dbPath: server.dbPath }));
			process.exit(0); // no stop(): the exit hook must clean up
			`,
			'module',
		);
		const pid = out.pid as number;
		await expect.poll(() => isAlive(pid), { timeout: 10_000 }).toBe(false);
		expect(existsSync(out.dbPath as string)).toBe(false);
	});
});
