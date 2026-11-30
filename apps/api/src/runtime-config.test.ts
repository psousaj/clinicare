import { describe, expect, it } from 'bun:test';
import { resolveApiPort, resolveWebPort } from './runtime-config';

describe('resolveWebPort', () => {
  it('defaults to 5173 and accepts a valid port', () => {
    expect(resolveWebPort(undefined, 3000)).toBe(5173);
    expect(resolveWebPort('8080', 3000)).toBe(8080);
  });

  it('rejects invalid values and a port equal to the API port', () => {
    expect(() => resolveWebPort('abc', 3000)).toThrow('WEB_PORT');
    expect(() => resolveWebPort('3000', 3000)).toThrow('WEB_PORT não pode colidir com API_PORT.');
  });
});

describe('resolveApiPort', () => {
  it('uses the default port when API_PORT is unset', () => {
    expect(resolveApiPort(undefined)).toBe(3000);
  });

  it('accepts an integer port in range', () => {
    expect(resolveApiPort('8080')).toBe(8080);
    expect(resolveApiPort('1')).toBe(1);
    expect(resolveApiPort('65535')).toBe(65535);
  });

  it('rejects non-integer, non-numeric, and out-of-range values', () => {
    for (const value of ['', ' 3000', '3000 ', '3.5', '0', '65536', 'abc']) {
      expect(() => resolveApiPort(value)).toThrow('API_PORT');
    }
  });
});
