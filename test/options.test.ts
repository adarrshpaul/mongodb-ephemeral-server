import { describe, expect, it } from 'vitest';
import {
	buildArgs,
	DEFAULT_WIREDTIGER_CACHE_GB,
	resolveOptions,
} from '../src/options.js';

describe('resolveOptions', () => {
	it('fills in defaults', () => {
		const options = resolveOptions({}, {});
		expect(options).toMatchObject({
			binary: 'mongod',
			port: undefined,
			ip: '127.0.0.1',
			dbPath: undefined,
			storageEngine: 'wiredTiger',
			dbName: 'test',
			args: [],
			startupTimeoutMs: 30_000,
			stopTimeoutMs: 10_000,
		});
	});

	it('takes the binary from MONGOD_BINARY when no option is given', () => {
		expect(
			resolveOptions({}, { MONGOD_BINARY: '/opt/mongo/mongod' }).binary,
		).toBe('/opt/mongo/mongod');
		expect(
			resolveOptions({ binary: '/x/mongod' }, { MONGOD_BINARY: '/y' }).binary,
		).toBe('/x/mongod');
	});

	it.each([
		'--port',
		'--port=1234',
		'--dbpath',
		'--bind_ip',
		'--storageEngine=inMemory',
	])('rejects %s in args, since an option covers it', (arg) => {
		expect(() => resolveOptions({ args: [arg] })).toThrow(TypeError);
	});

	it('rejects --logpath and --syslog, which would hide the ready message', () => {
		expect(() => resolveOptions({ args: ['--logpath=/tmp/x'] })).toThrow(
			/logPath/,
		);
		expect(() => resolveOptions({ args: ['--syslog'] })).toThrow(/onLog/);
	});

	it.each([0, -1, 65_536, 1.5, Number.NaN])('rejects port %s', (port) => {
		expect(() => resolveOptions({ port })).toThrow(RangeError);
	});

	it('rejects an unknown storage engine', () => {
		expect(() =>
			// @ts-expect-error: testing a value TypeScript would refuse
			resolveOptions({ storageEngine: 'ephemeralForTest' }),
		).toThrow(/wiredTiger/);
	});
});

describe('buildArgs', () => {
	it('builds the mongod command line with a small WiredTiger cache', () => {
		const args = buildArgs(resolveOptions({}, {}), 4567, '/tmp/db');
		expect(args).toEqual([
			'--port',
			'4567',
			'--dbpath',
			'/tmp/db',
			'--bind_ip',
			'127.0.0.1',
			'--storageEngine',
			'wiredTiger',
			'--wiredTigerCacheSizeGB',
			DEFAULT_WIREDTIGER_CACHE_GB,
		]);
	});

	it('keeps a cache size the caller set', () => {
		const args = buildArgs(
			resolveOptions({ args: ['--wiredTigerCacheSizeGB=1'] }, {}),
			1,
			'/d',
		);
		expect(args.filter((a) => a.includes('CacheSizeGB'))).toEqual([
			'--wiredTigerCacheSizeGB=1',
		]);
	});

	it('sets no cache size for the inMemory engine', () => {
		const args = buildArgs(
			resolveOptions({ storageEngine: 'inMemory' }, {}),
			1,
			'/d',
		);
		expect(args.some((a) => a.includes('SizeGB'))).toBe(false);
	});

	it('adds extra args last', () => {
		const args = buildArgs(resolveOptions({ args: ['--quiet'] }, {}), 1, '/d');
		expect(args.at(-1)).toBe('--quiet');
	});
});
