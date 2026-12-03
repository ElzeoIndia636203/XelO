import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateVerificationToken, sha256HexClient } from '../../src/lib/logic/qr';
import { verifyTurnstile } from '../../supabase/functions/_shared/turnstile';
import {
  formatPreflightResponse,
  formatPublicVerifyResponse,
  maskStudentName,
} from '../../supabase/functions/_shared/verify';

describe('Phase 4 public endpoints helpers', () => {
  const prevSecret = process.env.TURNSTILE_SECRET_KEY;
  const prevEnv = process.env.ENVIRONMENT;

  afterEach(() => {
    if (prevSecret === undefined) delete process.env.TURNSTILE_SECRET_KEY;
    else process.env.TURNSTILE_SECRET_KEY = prevSecret;
    if (prevEnv === undefined) delete process.env.ENVIRONMENT;
    else process.env.ENVIRONMENT = prevEnv;
    vi.restoreAllMocks();
  });

  it('masks student name and strips roll_no and attendance_pct from verify response', () => {
    expect(maskStudentName('Aarav Sharma')).toBe('Aarav S.');
    expect(maskStudentName('Diya')).toBe('Diya');
    expect(maskStudentName('')).toBe('Student');

    const res = formatPublicVerifyResponse({
      found: true,
      institution_name: 'Sanjivani University',
      course_code: 'CS101',
      course_title: 'Programming Lab',
      academic_year: '2026-27',
      semester: 'III',
      student_name: 'Aarav Sharma',
      roll_no: '2301001',
      attendance_pct: 92,
      internal_out_of_100: 88,
      final_status: 'coe_accepted',
      verification_code: 'XO-CS101-2301001-ABCD',
    });

    expect(res.found).toBe(true);
    if (res.found) {
      expect(res.student_name).toBe('Aarav S.');
      expect('roll_no' in res).toBe(false);
      expect('attendance_pct' in res).toBe(false);
    }
  });

  it('returns identical generic unavailable response for non-ok preflight states', () => {
    const a = formatPreflightResponse('not_onboarded');
    const b = formatPreflightResponse('deactivated');
    const c = formatPreflightResponse('domain_mismatch');
    const d = formatPreflightResponse(null);
    expect(a).toEqual(b);
    expect(b).toEqual(c);
    expect(c).toEqual(d);
    expect(a.status).toBe('unavailable');
    expect(formatPreflightResponse('ok')).toEqual({ status: 'ok', message: 'ok' });
  });

  it('generates 32-byte base64url tokens and SHA-256 hashes', async () => {
    const t = generateVerificationToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const h = await sha256HexClient(t);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
  });

  it('enforces Turnstile in production and verifies tokens via siteverify', async () => {
    delete process.env.TURNSTILE_SECRET_KEY;
    process.env.ENVIRONMENT = 'development';
    const devRes = await verifyTurnstile('', '1.2.3.4');
    expect(devRes.ok).toBe(true);
    expect(devRes.skipped).toBe(true);

    process.env.ENVIRONMENT = 'production';
    const prodMissing = await verifyTurnstile('', '1.2.3.4');
    expect(prodMissing.ok).toBe(false);
    expect(prodMissing.reason).toBe('turnstile_not_configured');

    process.env.TURNSTILE_SECRET_KEY = 'secret-key';
    const emptyTok = await verifyTurnstile('', '1.2.3.4');
    expect(emptyTok.ok).toBe(false);
    expect(emptyTok.reason).toBe('turnstile_required');

    const okFetch = vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 }));
    const verified = await verifyTurnstile('tok-123', '1.2.3.4', okFetch as unknown as typeof fetch);
    expect(verified.ok).toBe(true);
  });
});
