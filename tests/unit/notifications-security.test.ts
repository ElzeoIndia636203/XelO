import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { timingSafeEqual, validateSafeAppPath } from '../../supabase/functions/_shared/security';

describe('Phase 5 notifications security helpers', () => {
  it('validates push target URLs to same-origin /app paths only', () => {
    expect(validateSafeAppPath('/app')).toBe('/app');
    expect(validateSafeAppPath('/app/student/lab/123?tab=code')).toBe('/app/student/lab/123?tab=code');
    expect(validateSafeAppPath('https://evil.com/app')).toBeNull();
    expect(validateSafeAppPath('//evil.com/app')).toBeNull();
    expect(validateSafeAppPath('/app\\evil')).toBeNull();
    expect(validateSafeAppPath('/other')).toBeNull();
    expect(validateSafeAppPath('/appx')).toBeNull();
    expect(validateSafeAppPath('javascript:alert(1)')).toBeNull();
  });

  it('compares secrets in constant time', () => {
    expect(timingSafeEqual('secret-123', 'secret-123')).toBe(true);
    expect(timingSafeEqual('secret-123', 'secret-124')).toBe(false);
    expect(timingSafeEqual('secret-123', 'secret-1234')).toBe(false);
    expect(timingSafeEqual('', '')).toBe(false);
  });

  it('enforces safe URL validation in sw.js and hides Brevo error detail', () => {
    const sw = fs.readFileSync(path.resolve('public/sw.js'), 'utf8');
    expect(sw).toContain('safeAppUrl');
    expect(sw).toContain("parsed.origin === self.location.origin");

    const emailFn = fs.readFileSync(
      path.resolve('supabase/functions/send-notification-email/index.ts'),
      'utf8',
    );
    expect(emailFn).toContain('timingSafeEqual');
    expect(emailFn).not.toContain('detail: errText');

    const waFn = fs.readFileSync(
      path.resolve('supabase/functions/send-notification-whatsapp/index.ts'),
      'utf8',
    );
    expect(waFn).toContain('timingSafeEqual');
  });
});
