import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildUniformOtpRequestResponse,
  extractClientIp,
  sha256Hex,
} from '../../supabase/functions/_shared/loginOtp';

describe('login-otp hardening helpers', () => {
  it('extracts client IP from cf-connecting-ip or x-forwarded-for', () => {
    const h1 = new Headers({ 'cf-connecting-ip': '198.51.100.1', 'x-forwarded-for': '10.0.0.1' });
    expect(extractClientIp(h1)).toBe('198.51.100.1');

    const h2 = new Headers({ 'x-forwarded-for': '203.0.113.9, 10.0.0.2' });
    expect(extractClientIp(h2)).toBe('203.0.113.9');

    expect(extractClientIp(new Headers())).toBe('unknown');
  });

  it('hashes OTP codes deterministically and builds uniform anti-enumeration responses', async () => {
    const h = await sha256Hex(' 123456 ');
    expect(h).toHaveLength(64);
    expect(h).toBe(await sha256Hex('123456'));

    const r1 = buildUniformOtpRequestResponse({
      otpId: 'id-1',
      expiresAt: '2026-12-02T00:00:00Z',
      matchCode: '42',
      whatsappSent: false,
      whatsappReason: 'no_phone',
      channel: 'whatsapp',
    });
    const r2 = buildUniformOtpRequestResponse({
      otpId: 'id-2',
      expiresAt: '2026-12-02T00:00:00Z',
      matchCode: '42',
      whatsappSent: true,
      whatsappReason: 'ok',
      channel: 'whatsapp',
    });
    expect(Object.keys(r1)).toEqual(Object.keys(r2));
    expect(r1.cooldownSeconds).toBe(0);
    expect(r1.whatsappReason).toBe('no_phone');
    expect(r2.cooldownSeconds).toBe(120);
    expect(r2.whatsappReason).toBe('ok');
  });

  it('uses .eq() instead of .ilike() and does not leak not_onboarded / account_deactivated', () => {
    const src = fs.readFileSync(
      path.resolve('supabase/functions/login-otp/index.ts'),
      'utf8',
    );
    expect(src).not.toContain('.ilike(');
    expect(src).not.toContain("'not_onboarded'");
    expect(src).not.toContain("'account_deactivated'");
  });
});
