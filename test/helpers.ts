import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

/**
 * Finds a mongod to test against: MONGOD_BINARY, or `mongod` on the PATH.
 *
 * Without one, the integration tests are skipped so `pnpm test` still works
 * on a machine without MongoDB. CI sets REQUIRE_MONGOD=1, which turns a
 * missing mongod into a failure instead of a silent skip.
 */
function findMongod(): string | undefined {
	const fromEnv = process.env.MONGOD_BINARY;
	if (fromEnv) return fromEnv;
	const result = spawnSync('mongod', ['--version'], { encoding: 'utf8' });
	return result.status === 0 ? 'mongod' : undefined;
}

export const mongodBinary = findMongod();

if (!mongodBinary && process.env.REQUIRE_MONGOD === '1') {
	throw new Error(
		'REQUIRE_MONGOD=1 but no mongod was found. Set MONGOD_BINARY or add mongod to PATH.',
	);
}

export const hasMongod = mongodBinary !== undefined;

/** The built package in dist/. CI builds before testing and sets REQUIRE_DIST=1. */
export const distFolder = new URL('../dist/', import.meta.url);
export const hasDist = existsSync(new URL('index.cjs', distFolder));

if (!hasDist && process.env.REQUIRE_DIST === '1') {
	throw new Error('REQUIRE_DIST=1 but dist/ is missing. Run pnpm build first.');
}

/** True when the mongod under test is MongoDB Enterprise (has inMemory). */
export function isEnterprise(): boolean {
	if (!mongodBinary) return false;
	const result = spawnSync(mongodBinary, ['--version'], { encoding: 'utf8' });
	return /enterprise/i.test(result.stdout);
}

/**
 * True when a process with this pid is still running.
 * On Linux, a killed process whose parent is gone can linger as a "zombie"
 * until it is reaped; that counts as not running.
 */
export function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
	} catch {
		return false;
	}
	if (process.platform === 'linux') {
		try {
			const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
			// Field 3 is the state; the name in field 2 is in brackets.
			const state = stat.slice(
				stat.lastIndexOf(')') + 2,
				stat.lastIndexOf(')') + 3,
			);
			return state !== 'Z';
		} catch {
			return false;
		}
	}
	return true;
}

export { existsSync };
