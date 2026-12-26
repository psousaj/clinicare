import { describe, expect, it } from 'bun:test';
import { formatBytes, formatFileCount } from './storage-usage';

// O espaço entre número e unidade é inseparável, para não quebrar linha na coluna estreita.
const plain = (text: string) => text.replaceAll('\u00a0', ' ');

describe('storage usage formatting', () => {
  it('writes sizes in pt-BR, from bytes to gigabytes', () => {
    const cases: [number, string][] = [
      [0, '0 B'], [1, '1 B'], [999, '999 B'],
      [1_000, '1 KB'], [1_540, '1,5 KB'], [999_900, '999,9 KB'],
      [1_000_000, '1 MB'], [345_600_000, '345,6 MB'],
      [1_000_000_000, '1 GB'], [5_250_000_000, '5,3 GB'], [1_234_500_000_000, '1.234,5 GB'],
    ];
    for (const [bytes, text] of cases) expect(plain(formatBytes(bytes))).toBe(text);
  });

  it('moves to the next unit when rounding reaches it', () => {
    expect(plain(formatBytes(999_949))).toBe('999,9 KB');
    expect(plain(formatBytes(999_950))).toBe('1 MB');
    expect(plain(formatBytes(999_950_000))).toBe('1 GB');
  });

  it('counts files in the singular, in the plural and when there are none', () => {
    expect(formatFileCount(0)).toBe('Nenhum arquivo');
    expect(plain(formatFileCount(1))).toBe('1 arquivo');
    expect(plain(formatFileCount(2))).toBe('2 arquivos');
    expect(plain(formatFileCount(12_345))).toBe('12.345 arquivos');
  });

  it('keeps number and unit on the same line', () => {
    expect(formatBytes(1_540)).toBe('1,5\u00a0KB');
    expect(formatFileCount(2)).toBe('2\u00a0arquivos');
  });
});
