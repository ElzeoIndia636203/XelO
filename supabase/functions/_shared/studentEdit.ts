export function maskPhone(raw: string | null | undefined): string | null {
  const clean = (raw ?? '').replace(/[^0-9+]/g, '');
  if (!clean) return null;
  if (clean.length <= 4) return '*'.repeat(clean.length);
  return `${'*'.repeat(clean.length - 4)}${clean.slice(-4)}`;
}

export function normalizePhoneDigits(raw: string | null | undefined): string {
  return (raw ?? '').replace(/[^0-9]/g, '');
}

export function validateStudentEditPermissions({
  isAdmin,
  isActivated,
  emailChanged,
  phoneChanged,
}: {
  isAdmin: boolean;
  isActivated: boolean;
  emailChanged: boolean;
  phoneChanged: boolean;
}): { ok: true } | { ok: false; code: 'activated_student_email_forbidden' | 'activated_student_phone_forbidden' } {
  if (isActivated && !isAdmin) {
    if (emailChanged) {
      return { ok: false, code: 'activated_student_email_forbidden' };
    }
    if (phoneChanged) {
      return { ok: false, code: 'activated_student_phone_forbidden' };
    }
  }
  return { ok: true };
}
