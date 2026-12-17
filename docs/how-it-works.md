# How it works

This page explains what happens inside `start()` and `stop()`, and why version
2 works the way it does. For how to use the package, see the
[README](../README.md).

## start()

1. **Data folder.** With no `dbPath`, a new folder is made with
   `fs.mkdtemp` in the system temp folder, named
   `mongodb-ephemeral-server-XXXXXX`. A `dbPath` you pass is created if it is
   missing.
2. **Port.** With no `port`, the package asks the OS for a free one: it opens
   a TCP server on port 0, reads the port the OS picked, and closes it again.
3. **Launch.** `mongod` is started with:

   ```
   --port <port> --dbpath <folder> --bind_ip 127.0.0.1
   --storageEngine wiredTiger --wiredTigerCacheSizeGB 0.25
   <your args>
   ```

4. **Wait until ready.** Since MongoDB 4.4, mongod writes its log as one JSON
   object per line to stdout, and every message has a fixed numeric id. The
   package reads that output and resolves `start()` on id **23016**,
   "Waiting for connections", which mongod prints once it accepts clients.
   Matching the id rather than the English text means a reworded message
   does not break anything.
5. **Or fail clearly.** `start()` rejects if any of these happens first:
   - mongod cannot be launched (for example `ENOENT`, not found),
   - mongod exits (wrong flag, port taken, unknown storage engine...),
   - `startupTimeoutMs` passes.

   The last 30 log lines are kept in memory, so the error can show what
   mongod said. mongod is killed and the temp folder removed before the
   promise rejects.
6. **Port race.** Between closing the probe server in step 2 and mongod
   binding the port, another program could take it. When mongod then fails
   with "address already in use" (exit code 48), `start()` picks a new port
   and tries again, up to 3 times. With a fixed `port` it does not retry.

## stop()

1. mongod gets **SIGTERM**, which makes it shut down cleanly.
2. If it has not exited after `stopTimeoutMs`, it gets **SIGKILL**.
3. The package waits for the process to fully exit (its `close` event), so no
   file is still open, then deletes the temp folder. A `dbPath` you passed is
   never deleted.

## If Node exits without stop()

Running servers are kept in a module-level list. One `process.on('exit')`
hook kills their mongod with SIGKILL and removes their temp folders with
synchronous calls (an exit handler cannot wait for promises). This covers
`process.exit()` and a crashed test run.

It cannot cover `kill -9` of the Node process itself. When you press Ctrl+C in
a terminal, the signal goes to mongod too, because it is in the same process
group.

## Why the changes from 1.x

| Problem in 1.x                                                                                                                          | What 2.x does                                                                                      |
| --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Used the `ephemeralForTest` engine and `--nojournal`. MongoDB 7.0 removed both, so mongod would not start.                              | Uses WiredTiger in a temp folder. `inMemory` is an option for Enterprise.                          |
| `start()` returned at once, before mongod was ready, so the first connection could fail.                                                | `start()` is async and resolves only after "Waiting for connections".                              |
| Errors were thrown inside child process event callbacks, which no `try`/`catch` can reach, so they crashed the test run.                | Every error is a rejected promise from `start()` or `stop()`.                                      |
| `stop()` used SIGKILL and left the data folder behind.                                                                                  | Clean SIGTERM shutdown, then the temp folder is deleted.                                           |
| You had to pick a port and folders yourself, so parallel tests could clash.                                                             | A free port and a unique temp folder by default.                                                   |
| `getDbUri()` used `localhost`. Since Node 17 that can resolve to IPv6 `::1` first, while mongod listens on IPv4 `127.0.0.1` by default. | URIs use `127.0.0.1`, the address mongod is bound to.                                              |
| `mongodExeLocation` was Windows-only and set mongod's working folder.                                                                   | A `binary` option with the full path to mongod, on every OS.                                       |
| `tsconfig` had `noEmit: true` while `package.json` pointed at `dist/index.js`, so the build made nothing.                               | tsdown builds ESM and CommonJS files with types; publint and attw check the result on every build. |

## Why no replica set (yet)

Transactions and change streams need a replica set. Starting one needs a
`replSetInitiate` command sent over the MongoDB wire protocol, which would
mean either a dependency on the `mongodb` driver or our own protocol code.
Both go against keeping this package small, so it is left out for now.
