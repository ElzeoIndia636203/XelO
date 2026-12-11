import { describe, expect, it } from 'vitest';
import { formatDateIst, formatDateTimeIst, formatTimeIst, formatTopbarDateTimeIst, todayIso } from '../../src/lib/format';

describe('format helpers', () => {
  it('formats dates and times in IST', () => {
    const sample = '2026-11-25T09:30:00.000Z';
    expect(formatDateIst(sample)).toContain('2026');
    expect(formatTimeIst(sample)).toMatch(/3:00\s*pm/i);
    expect(formatTopbarDateTimeIst(new Date(sample))).toMatch(/25\s+Nov\s+2026\s+·\s+0?3:00\s*pm/i);
  });

  it('returns fallback dash for invalid date inputs', () => {
    expect(formatDateIst('')).toBe('—');
    expect(formatTimeIst('not-a-date')).toBe('—');
    expect(formatDateTimeIst(new Date('invalid'))).toBe('—');
    expect(formatTopbarDateTimeIst(new Date('invalid'))).toBe('—');
  });

  it('returns YYYY-MM-DD for todayIso', () => {
    expect(todayIso(new Date('2026-11-25T20:00:00.000Z'))).toBe('2026-11-26');
  });
});
