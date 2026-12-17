import { createServer } from 'node:net';

/**
 * Asks the operating system for a free TCP port on `host`.
 *
 * It opens a server on port 0 (which means "any free port"), reads the port
 * the OS picked, and closes the server again. Another program could take the
 * port in the short gap before mongod binds it, so the server retries with a
 * new port when mongod reports "address already in use".
 */
export function getFreePort(host = '127.0.0.1'): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = createServer();
		server.unref();
		server.once('error', reject);
		server.listen({ port: 0, host }, () => {
			const address = server.address();
			const port = typeof address === 'object' && address ? address.port : 0;
			server.close(() => {
				if (port > 0) resolve(port);
				else reject(new Error('Could not read the free port from the OS'));
			});
		});
	});
}
