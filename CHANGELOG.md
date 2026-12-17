# Changelog

## 2.0.0 (unreleased)

A rewrite. The 1.x code is in the git history.

### Breaking

- `MongoInstance` is replaced by `MongoEphemeralServer`, which takes one
  options object. See "Upgrading from 1.x" in the README.
- `start()` and `stop()` return promises and must be awaited.
- Data is stored with WiredTiger in a temporary folder instead of the
  `ephemeralForTest` engine, which MongoDB 7.0 removed.
- Needs Node.js 22 or newer.

### Added

- Free port and temporary data folder by default.
- `start()` waits until mongod accepts connections.
- Errors as rejected promises, with mongod's last log lines.
- Clean shutdown, temp folder removed, cleanup when Node exits.
- `await using` support, `onLog` and `logPath` options.
- ESM and CommonJS builds with types.
- Tests against a real mongod, CI on Node 22/24 and MongoDB 7.0/8.0.

### Fixed

- The build produced no `dist/` files (`noEmit` was on).

## 1.0.7 (2021-10-14)

Last version published to npm.
