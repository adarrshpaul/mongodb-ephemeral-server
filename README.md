# mongodb-ephemeral-server

[![CI](https://github.com/adarrshpaul/mongodb-ephemeral-server/actions/workflows/ci.yml/badge.svg)](https://github.com/adarrshpaul/mongodb-ephemeral-server/actions/workflows/ci.yml)
[![MIT License](https://img.shields.io/github/license/adarrshpaul/mongodb-ephemeral-server)](LICENSE)

A throwaway MongoDB server for your tests.

It starts a real `mongod` on a free port with its own temporary data folder,
waits until MongoDB accepts connections, and deletes everything again when
you call `stop()`.

```ts
import { MongoEphemeralServer } from 'mongodb-ephemeral-server';

const server = await MongoEphemeralServer.start();
console.log(server.uri); // mongodb://127.0.0.1:41873/test
await server.stop(); // mongod stopped, temp folder deleted
```

- **Small:** no runtime dependencies. It uses the `mongod` you already have,
  so nothing is downloaded at install time.
- **Safe to run in parallel:** every server gets its own free port and folder.
- **Errors you can catch:** `start()` rejects with mongod's own log lines when
  something goes wrong, instead of crashing your test run.
- **No leftovers:** if your tests crash, mongod is still killed and the temp
  folder removed when Node exits.
- **ESM and CommonJS**, with TypeScript types.

## Contents

- [Requirements](#requirements)
- [Install](#install)
- [Usage](#usage): [Vitest](#vitest), [Jest](#jest), [node:test](#nodetest), [Mongoose](#mongoose)
- [Options](#options)
- [API](#api)
- [Errors](#errors)
- [Is the data in memory?](#is-the-data-in-memory)
- [Compared with mongodb-memory-server](#compared-with-mongodb-memory-server)
- [Upgrading from 1.x](#upgrading-from-1x)
- [Development](#development)

## Requirements

- Node.js 22 or newer.
- A `mongod` binary. MongoDB 7.0 and 8.0 are tested in CI. Either have
  `mongod` on your `PATH`, or say where it is with the `binary` option or the
  `MONGOD_BINARY` environment variable.

Ways to get `mongod`: [install MongoDB Community](https://www.mongodb.com/docs/manual/installation/),
or, on Linux, copy the binary out of the official Docker image:

```sh
id=$(docker create mongo:8.0)
docker cp "$id:/usr/bin/mongod" ./mongod
docker rm "$id"
export MONGOD_BINARY="$PWD/mongod"
```

## Install

```sh
pnpm add -D mongodb-ephemeral-server
```

## Usage

### Vitest

Start one server for the whole run in a global setup file, and hand its
address to the tests with `provide` and `inject`:

```ts
// vitest.config.ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
	test: { globalSetup: ['./test/global-setup.ts'] },
});
```

```ts
// test/global-setup.ts
import type { TestProject } from 'vitest/node';
import { MongoEphemeralServer } from 'mongodb-ephemeral-server';

export default async function setup(project: TestProject) {
	const server = await MongoEphemeralServer.start();
	project.provide('mongoUri', server.uri);
	// Vitest calls this when the run ends.
	return async () => {
		await server.stop();
	};
}

declare module 'vitest' {
	export interface ProvidedContext {
		mongoUri: string;
	}
}
```

```ts
// test/users.test.ts
import { MongoClient } from 'mongodb';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';

let client: MongoClient;

beforeAll(async () => {
	client = await MongoClient.connect(inject('mongoUri'));
});

afterAll(async () => {
	await client.close();
});

it('saves a user', async () => {
	const users = client.db().collection('users');
	await users.insertOne({ name: 'Ada' });
	expect(await users.countDocuments()).toBe(1);
});
```

### Jest

One server per test file:

```js
const { MongoClient } = require('mongodb');
const { MongoEphemeralServer } = require('mongodb-ephemeral-server');

let server;
let client;

beforeAll(async () => {
	server = await MongoEphemeralServer.start();
	client = await MongoClient.connect(server.getUri('users'));
});

afterAll(async () => {
	await client?.close();
	await server?.stop(); // safe even if start() failed
});

test('saves a user', async () => {
	const users = client.db().collection('users');
	await users.insertOne({ name: 'Ada' });
	expect(await users.countDocuments()).toBe(1);
});
```

### node:test

With `await using` (TypeScript, or plain JavaScript on Node 24+), the server
stops by itself at the end of the block:

```ts
import { test } from 'node:test';
import { MongoClient } from 'mongodb';
import { MongoEphemeralServer } from 'mongodb-ephemeral-server';

test('saves a user', async () => {
	await using server = await MongoEphemeralServer.start();
	const client = await MongoClient.connect(server.uri);
	try {
		await client.db().collection('users').insertOne({ name: 'Ada' });
	} finally {
		await client.close();
	}
});
```

### Mongoose

Mongoose takes the same address: `await mongoose.connect(server.getUri('app'))`.
Call `await mongoose.disconnect()` before `await server.stop()`.

## Options

All options are optional.

| Option             | Default                         | What it does                                                                                                 |
| ------------------ | ------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `binary`           | `$MONGOD_BINARY`, else `mongod` | Path to the `mongod` executable.                                                                             |
| `port`             | a free port                     | Port to listen on. Leave it unset unless you need a fixed one.                                               |
| `ip`               | `127.0.0.1`                     | Address to listen on. The default keeps the server private to your machine.                                  |
| `dbPath`           | a new temp folder               | Folder for the data. A folder you pass is created if missing and **never deleted**.                          |
| `storageEngine`    | `wiredTiger`                    | `wiredTiger`, or `inMemory` (MongoDB Enterprise only). See [Is the data in memory?](#is-the-data-in-memory). |
| `dbName`           | `test`                          | Database used by `uri`, and by `getUri()` with no argument.                                                  |
| `args`             | `[]`                            | Extra mongod flags, e.g. `['--setParameter', 'enableTestCommands=1']`.                                       |
| `startupTimeoutMs` | `30000`                         | How long to wait for mongod to accept connections.                                                           |
| `stopTimeoutMs`    | `10000`                         | How long `stop()` waits for a clean shutdown before it force-kills mongod.                                   |
| `logPath`          | none                            | Also write mongod's log to this file.                                                                        |
| `onLog`            | none                            | `(line: string) => void`, called with every log line. Handy for debugging.                                   |

The package sets `--port`, `--dbpath`, `--bind_ip` and `--storageEngine`
itself, so passing those in `args` is an error; use the options instead.
`--logpath` is refused too, because the package reads mongod's log to know
when it is ready. With WiredTiger, the cache is limited to 0.25 GB unless you
pass your own `--wiredTigerCacheSizeGB`, so several servers can run at once
without each taking half your RAM.

## API

### `new MongoEphemeralServer(options?)`

Creates a server without starting it. Options are checked here, so mistakes
throw straight away.

### `MongoEphemeralServer.start(options?)` → `Promise<MongoEphemeralServer>`

Creates and starts a server in one step.

### `server.start()` → `Promise<void>`

Starts mongod and resolves once it accepts connections. If a picked port turns
out to be taken, it tries again with a new one, up to 3 times. If the start
fails, everything it created is cleaned up before the promise rejects.

### `server.stop()` → `Promise<void>`

Asks mongod to shut down cleanly (SIGTERM, then SIGKILL after
`stopTimeoutMs`), waits for it to exit, then deletes the temp folder. On a
server that is not running it does nothing, so it is safe in `afterAll`.

A stopped server can be started again. It gets a new port and folder.

### Properties

| Property            | Value                                                                  |
| ------------------- | ---------------------------------------------------------------------- |
| `server.uri`        | Connection string for `dbName`, e.g. `mongodb://127.0.0.1:41873/test`. |
| `server.getUri(db)` | Connection string for another database.                                |
| `server.port`       | The port in use.                                                       |
| `server.dbPath`     | The data folder in use.                                                |
| `server.ip`         | The address mongod listens on.                                         |
| `server.pid`        | mongod's process id, or `undefined`.                                   |
| `server.state`      | `'stopped'`, `'starting'`, `'running'` or `'stopping'`.                |
| `server.running`    | `true` while mongod is up. Turns `false` if mongod crashes.            |

`uri`, `getUri()`, `port` and `dbPath` throw if the server is not running, so
you never connect to a wrong address by accident.

`server[Symbol.asyncDispose]()` calls `stop()`. That is what makes
`await using` work.

## Errors

All errors extend `MongoEphemeralError`.

- **`MongodStartError`**: mongod could not be launched (for example, it was
  not found), or it exited before it was ready. `error.exitCode` has mongod's
  exit code and `error.logTail` its last log lines, which are also in the
  message. Common cases get a plain hint, such as a port that is already in
  use, or `inMemory` on MongoDB Community.
- **`MongodTimeoutError`** (a kind of `MongodStartError`): mongod was not
  ready within `startupTimeoutMs`. It has been killed.

```ts
import {
	MongodStartError,
	MongoEphemeralServer,
} from 'mongodb-ephemeral-server';

try {
	await MongoEphemeralServer.start({ binary: '/opt/mongodb/bin/mongod' });
} catch (error) {
	if (error instanceof MongodStartError) console.error(error.logTail);
	throw error;
}
```

## Is the data in memory?

Not by default, and that is a deliberate change from 1.x.

Version 1 used MongoDB's `ephemeralForTest` storage engine, which kept data in
memory. MongoDB 7.0 removed that engine (mongod stops with "unknown storage
engine"), and the versions that still have it have reached end of life. The
engine that keeps data in RAM today, `inMemory`, is only in MongoDB
**Enterprise**.

So by default this package uses WiredTiger, MongoDB's normal engine, writing
to a fresh temporary folder that is deleted on `stop()`. For tests the result
is the same: every server starts empty and nothing is left behind. Test
databases are small, so the disk writes are rarely noticeable. If you want the
data folder in RAM on Linux, point `dbPath` at a folder under `/dev/shm`
(remember that a `dbPath` you pass is not deleted for you).

With MongoDB Enterprise you can set `storageEngine: 'inMemory'`.

## Compared with mongodb-memory-server

[mongodb-memory-server](https://github.com/typegoose/mongodb-memory-server) is
the popular choice and does more: it downloads and caches a mongod for you,
and supports replica sets. Pick it if you want those.

This package is for when you already have mongod (installed locally, in a
Docker image, or in CI) and want something small, with no download step and
no runtime dependencies.

Not supported yet: replica sets (and so transactions and change streams),
authentication, and downloading mongod.

## Upgrading from 1.x

Version 2 is a rewrite, and the API changed.

| 1.x                                                     | 2.x                                                                         |
| ------------------------------------------------------- | --------------------------------------------------------------------------- |
| `new MongoInstance(port, logPath, dbPath, exeLocation)` | `new MongoEphemeralServer({ port, logPath, dbPath, binary })`, all optional |
| `instance.start()`, returned before mongod was ready    | `await server.start()`                                                      |
| `instance.stop()`, SIGKILL, files left behind           | `await server.stop()`, clean shutdown, temp folder removed                  |
| `instance.getDbUri('users')`, using `localhost`         | `server.getUri('users')`, using `127.0.0.1`                                 |
| `instance.debug()`                                      | `onLog: (line) => console.log(line)`                                        |
| `mongodExeLocation`, a folder, Windows only             | `binary`, the full path to mongod, any OS                                   |
| `ephemeralForTest` engine, needs MongoDB 6.0 or older   | WiredTiger in a temp folder, works on MongoDB 7.0 and 8.0                   |

[docs/how-it-works.md](docs/how-it-works.md) explains why each change was made.

## Development

```sh
pnpm install
export MONGOD_BINARY=/path/to/mongod   # or have mongod on your PATH
pnpm check                             # lint, typecheck, test, build
```

Without a mongod, the tests that need one are skipped. More in
[docs/development.md](docs/development.md).

## Authors

Adarrsh Paul and Roshan Raj. Started in 2021, rebuilt for MongoDB 7 and 8 in
2026.

## License

MIT. See [LICENSE](LICENSE).
