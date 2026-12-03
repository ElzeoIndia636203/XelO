import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  maskPhone,
  normalizePhoneDigits,
  validateStudentEditPermissions,
} from '../../supabase/functions/_shared/studentEdit';

describe('update-course-student hardening', () => {
  it('masks phone numbers and normalizes digits', () => {
    expect(maskPhone('+919876543210')).toBe('*********3210');
    expect(maskPhone('1234')).toBe('****');
    expect(maskPhone('')).toBeNull();
    expect(normalizePhoneDigits('+91 98765-43210')).toBe('919876543210');
  });

  it('prevents faculty from changing email or phone of activated students while allowing super_admin', () => {
    expect(
      validateStudentEditPermissions({
        isAdmin: false,
        isActivated: true,
        emailChanged: true,
        phoneChanged: false,
      }),
    ).toEqual({ ok: false, code: 'activated_student_email_forbidden' });

    expect(
      validateStudentEditPermissions({
        isAdmin: false,
        isActivated: true,
        emailChanged: false,
        phoneChanged: true,
      }),
    ).toEqual({ ok: false, code: 'activated_student_phone_forbidden' });

    expect(
      validateStudentEditPermissions({
        isAdmin: false,
        isActivated: false,
        emailChanged: true,
        phoneChanged: true,
      }),
    ).toEqual({ ok: true });

    expect(
      validateStudentEditPermissions({
        isAdmin: true,
        isActivated: true,
        emailChanged: true,
        phoneChanged: true,
      }),
    ).toEqual({ ok: true });
  });

  it('uses .eq() instead of .ilike(), omits email_confirm: true, and revokes sessions', () => {
    const src = fs.readFileSync(
      path.resolve('supabase/functions/update-course-student/index.ts'),
      'utf8',
    );
    expect(src).not.toContain('.ilike(');
    expect(src).not.toContain('email_confirm: true');
    expect(src).toContain('revoke_user_sessions');
  });
});
