import { describe, expect, it } from 'vitest';
import { buildCsv } from '../../src/lib/csv';

describe('buildCsv', () => {
  it('prepends UTF-8 BOM and escapes commas, quotes, and newlines', () => {
    const csv = buildCsv(
      ['PRN', 'Student Name', 'Note'],
      [
        ['2126PMIM1001', 'Aarav, K.', 'Line 1\nLine "2"'],
        ['2126PMIM1002', null, 42],
      ],
    );
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv.slice(1)).toBe(
      'PRN,Student Name,Note\r\n2126PMIM1001,"Aarav, K.","Line 1\nLine ""2"""\r\n2126PMIM1002,,42',
    );
  });
});
