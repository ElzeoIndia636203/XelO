import { describe, expect, it } from 'vitest';
import { verifyStudentPrnPassword } from '../../supabase/functions/_shared/studentPassword';

describe('verifyStudentPrnPassword', () => {
  it('matches PRN case-insensitively and ignores surrounding whitespace', () => {
    expect(verifyStudentPrnPassword('2126PMIM1039', '2126PMIM1039')).toBe(true);
    expect(verifyStudentPrnPassword('  2126pmim1039 ', '2126PMIM1039')).toBe(true);
  });

  it('rejects empty, missing, or mismatched passwords', () => {
    expect(verifyStudentPrnPassword('', '2126PMIM1039')).toBe(false);
    expect(verifyStudentPrnPassword('2126PMIM1039', null)).toBe(false);
    expect(verifyStudentPrnPassword('2126PMIM1039', '')).toBe(false);
    expect(verifyStudentPrnPassword('2126PMIM1040', '2126PMIM1039')).toBe(false);
  });
});
