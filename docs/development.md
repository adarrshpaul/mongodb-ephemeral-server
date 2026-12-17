# Development

## Setup

```sh
pnpm install
```

The tests need a real `mongod`. Point `MONGOD_BINARY` at one, or put `mongod`
on your `PATH`:

```sh
export MONGOD_BINARY=/usr/local/bin/mongod
```

On Linux you can take it from the official Docker image:

```sh
id=$(docker create mongo:8.0)
docker cp "$id:/usr/bin/mongod" ./mongod
docker rm "$id"
export MONGOD_BINARY="$PWD/mongod"
```

## Scripts

| Script           | What it does                                                                               |
| ---------------- | ------------------------------------------------------------------------------------------ |
| `pnpm build`     | Builds `dist/` with tsdown (ESM + CommonJS + types), then checks it with publint and attw. |
| `pnpm typecheck` | Runs `tsc --noEmit` on the source and tests.                                               |
| `pnpm lint`      | Biome: lint and format check. `pnpm lint:fix` fixes what it can.                           |
| `pnpm test`      | Vitest, once. `pnpm test:watch` keeps it running.                                          |
| `pnpm check`     | Lint, typecheck, build, then test. Runs before `pnpm publish` too.                         |

## Tests

| File                      | What it covers                                                      | Needs mongod                |
| ------------------------- | ------------------------------------------------------------------- | --------------------------- |
| `test/options.test.ts`    | Defaults, option checks, the mongod command line.                   | no                          |
| `test/log.test.ts`        | Reading mongod's JSON log lines.                                    | no                          |
| `test/server.test.ts`     | Start, stop, parallel servers, errors, timeouts, logs, crashes.     | yes                         |
| `test/port-retry.test.ts` | Retrying with a new port when the picked one is taken.              | yes                         |
| `test/dist.test.ts`       | The built `dist/` with `require()` and `import`, and the exit hook. | yes, and `pnpm build` first |

Without mongod, those tests are skipped. In CI, `REQUIRE_MONGOD=1` and
`REQUIRE_DIST=1` turn a missing mongod or `dist/` into a failure instead.

## CI

`.github/workflows/ci.yml` runs lint, typecheck, build and test on Node 22 and
24, against MongoDB 7.0 and 8.0. It copies `mongod` out of the official
`mongo` Docker image for each version.

## Releasing

Publishing is a manual step.

1. Update `CHANGELOG.md` and the version in `package.json`.
2. `pnpm publish` (runs `pnpm check` first through `prepublishOnly`).

The npm account that owns the package must do the publish.
