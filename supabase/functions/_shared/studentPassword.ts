import { timingSafeEqual } from './security.ts';

/**
 * Verifies a student's PRN password using case-insensitive trimmed comparison
 * in constant time.
 */
export function verifyStudentPrnPassword(
  inputPassword: string,
  expectedPrn: string | null | undefined,
): boolean {
  const actual = inputPassword.trim().toLowerCase();
  const expected = (expectedPrn ?? '').trim().toLowerCase();
  if (!actual || !expected) return false;
  return timingSafeEqual(actual, expected);
}
