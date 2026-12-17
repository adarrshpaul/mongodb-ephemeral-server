import { describe, expect, it } from 'vitest';
import {
	isAddressInUse,
	isReadyLine,
	LineBuffer,
	parseLogLine,
} from '../src/log.js';

// Real lines from mongod 8.0, shortened.
const READY =
	'{"t":{"$date":"2026-12-17T02:57:25.741+00:00"},"s":"I","c":"NETWORK","id":23016,"ctx":"listener","msg":"Waiting for connections","attr":{"port":27017,"ssl":"off"}}';
const IN_USE =
	'{"t":{"$date":"2026-12-17T02:57:25.741+00:00"},"s":"E","c":"NETWORK","id":23024,"ctx":"initandlisten","msg":"Failed to set up listener","attr":{"error":{"code":9001,"codeName":"SocketException","errmsg":"Address already in use"}}}';

describe('parseLogLine', () => {
	it('parses a JSON log line', () => {
		expect(parseLogLine(READY)).toMatchObject({
			id: 23016,
			msg: 'Waiting for connections',
		});
	});

	it('returns undefined for text and broken JSON', () => {
		expect(
			parseLogLine("Error parsing command line: unrecognised option '--x'"),
		).toBeUndefined();
		expect(parseLogLine('{not json')).toBeUndefined();
		expect(parseLogLine('')).toBeUndefined();
	});
});

describe('isReadyLine', () => {
	it('spots "Waiting for connections" by its log id', () => {
		expect(isReadyLine(parseLogLine(READY))).toBe(true);
		expect(isReadyLine(parseLogLine(IN_USE))).toBe(false);
		expect(isReadyLine(undefined)).toBe(false);
	});
});

describe('isAddressInUse', () => {
	it('matches exit code 48 or the log text', () => {
		expect(isAddressInUse(48, [])).toBe(true);
		expect(isAddressInUse(1, [IN_USE])).toBe(true);
		expect(isAddressInUse(1, [READY])).toBe(false);
	});
});

describe('LineBuffer', () => {
	it('keeps only the newest lines', () => {
		const buffer = new LineBuffer(2);
		for (const line of ['a', 'b', 'c']) buffer.push(line);
		expect(buffer.toArray()).toEqual(['b', 'c']);
	});
});
