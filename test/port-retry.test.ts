/**
 * When start() picks a free port, another program can grab it before mongod
 * binds it. start() should then try again with a new port. We force that race
 * by making the first "free" port one that is already taken.
 */
import { createServer } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { hasMongod, mongodBinary } from './helpers.js';

const blocker = createServer();
let takenPort = 0;

vi.mock('../src/port.js', async (importOriginal) => {
	const original = await importOriginal<typeof import('../src/port.js')>();
	let calls = 0;
	return {
		getFreePort: vi.fn(async (host?: string) => {
			calls += 1;
			return calls === 1 ? takenPort : original.getFreePort(host);
		}),
	};
});

describe.skipIf(!hasMongod)('port retry', () => {
	beforeAll(async () => {
		await new Promise<void>((resolve) =>
			blocker.listen({ port: 0, host: '127.0.0.1' }, resolve),
		);
		const address = blocker.address();
		takenPort = typeof address === 'object' && address ? address.port : 0;
	});
	afterAll(async () => {
		await new Promise((resolve) => blocker.close(resolve));
	});

	it('tries a new port when the picked one is taken', async () => {
		const { MongoEphemeralServer } = await import('../src/index.js');
		const { getFreePort } = await import('../src/port.js');
		const server = await MongoEphemeralServer.start({ binary: mongodBinary });
		try {
			expect(server.port).not.toBe(takenPort);
			expect(getFreePort).toHaveBeenCalledTimes(2);
		} finally {
			await server.stop();
		}
	});
});
