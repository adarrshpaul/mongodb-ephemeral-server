/**
 * mongodb-ephemeral-server: a throwaway MongoDB server for tests.
 *
 * Starts a real `mongod` on a free port with a temporary data folder, waits
 * until it accepts connections, and removes everything again on `stop()`.
 *
 * @packageDocumentation
 */

export {
	MongodStartError,
	MongodTimeoutError,
	MongoEphemeralError,
} from './errors.js';
export type {
	MongoEphemeralServerOptions,
	StorageEngine,
} from './options.js';
export { MongoEphemeralServer, type ServerState } from './server.js';
