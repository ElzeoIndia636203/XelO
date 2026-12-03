import { describe, expect, it } from 'vitest';
import { as, err, freshDb } from './harness';

const INST_ID = '10000000-0000-0000-0000-000000000001';
const SCHOOL_ID = '20000000-0000-0000-0000-000000000001';
const DEPT_CSE = '30000000-0000-0000-0000-000000000001';
const USER_1 = '00000000-0000-0000-0000-000000000020';

describe('Phase 2 Login OTP & In-App Authenticator hardening', () => {
  it('enforces atomic attempt cap (max 5), atomic single-consume replay protection, expiry, number matching, and IP rate limit', async () => {
    const db = await freshDb();
    await db.exec(`
      INSERT INTO institutions (id, name, email_domain, plan, plan_start, plan_end)
      VALUES ('${INST_ID}', 'Sanjivani University', 'sanjivani.edu.in', 'pro', CURRENT_DATE, (CURRENT_DATE + interval '30 days')::date);
      INSERT INTO schools (id, institution_id, name) VALUES ('${SCHOOL_ID}', '${INST_ID}', 'SET');
      INSERT INTO departments (id, institution_id, school_id, code, name) VALUES ('${DEPT_CSE}', '${INST_ID}', '${SCHOOL_ID}', 'CSE', 'CSE');
      INSERT INTO invites (email, institution_id, role, full_name, school_id, department_id, roll_no)
      VALUES ('stu1@sanjivani.edu.in', '${INST_ID}', 'student', 'Stu One', '${SCHOOL_ID}', '${DEPT_CSE}', '2301001');
      INSERT INTO auth.users (id, email) VALUES ('${USER_1}', 'stu1@sanjivani.edu.in');
    `);

    // 1. Concurrent wrong guesses lock at 5 and never exceed 5 attempts
    const otp1Res = await db.query<{ id: string }>(
      `INSERT INTO in_app_otps (institution_id, user_id, purpose, context_label, display_code, code_hash, approval_match_code)
       VALUES ($1, $2, 'login_verify', 'Sign-in', '123456', hash_otp_code('123456'), '42')
       RETURNING id`,
      [INST_ID, USER_1],
    );
    const otp1 = otp1Res.rows[0]!.id;

    const guesses = await Promise.all(
      Array.from({ length: 7 }, () =>
        db.query<{ r: { ok: boolean; error: string } }>(
          `SELECT login_otp_verify_and_consume($1, $2, '000000') AS r`,
          [otp1, USER_1],
        ),
      ),
    );
    expect(guesses.every((g) => g.rows[0]!.r.ok === false)).toBe(true);

    const lockedRow = await db.query<{ attempts: number; status: string; display_code: string }>(
      `SELECT attempts, status, display_code FROM in_app_otps WHERE id = $1`,
      [otp1],
    );
    expect(lockedRow.rows[0]!.attempts).toBe(5);
    expect(lockedRow.rows[0]!.status).toBe('locked');
    expect(lockedRow.rows[0]!.display_code).toBe('');

    // Even correct code is rejected once locked
    const afterLock = await db.query<{ r: { ok: boolean; error: string } }>(
      `SELECT login_otp_verify_and_consume($1, $2, '123456') AS r`,
      [otp1, USER_1],
    );
    expect(afterLock.rows[0]!.r).toEqual({ ok: false, error: 'otp_locked', http_status: 403 });

    // 2. Concurrent valid verify: only ONE succeeds, second gets otp_not_pending (replay blocked)
    const otp2Res = await db.query<{ id: string }>(
      `INSERT INTO in_app_otps (institution_id, user_id, purpose, context_label, display_code, code_hash)
       VALUES ($1, $2, 'login_verify', 'Sign-in', '654321', hash_otp_code('654321'))
       RETURNING id`,
      [INST_ID, USER_1],
    );
    const otp2 = otp2Res.rows[0]!.id;

    const [v1, v2] = await Promise.all([
      db.query<{ r: { ok: boolean; error?: string } }>(
        `SELECT login_otp_verify_and_consume($1, $2, '654321') AS r`,
        [otp2, USER_1],
      ),
      db.query<{ r: { ok: boolean; error?: string } }>(
        `SELECT login_otp_verify_and_consume($1, $2, '654321') AS r`,
        [otp2, USER_1],
      ),
    ]);
    const okCount = [v1.rows[0]!.r, v2.rows[0]!.r].filter((x) => x.ok === true).length;
    expect(okCount).toBe(1);

    // 3. Expired OTP is rejected
    const otp3Res = await db.query<{ id: string }>(
      `INSERT INTO in_app_otps (institution_id, user_id, purpose, context_label, display_code, code_hash, expires_at)
       VALUES ($1, $2, 'login_verify', 'Sign-in', '111222', hash_otp_code('111222'), now() - interval '10 seconds')
       RETURNING id`,
      [INST_ID, USER_1],
    );
    const otp3 = otp3Res.rows[0]!.id;
    const expRes = await db.query<{ r: { ok: boolean; error: string } }>(
      `SELECT login_otp_verify_and_consume($1, $2, '111222') AS r`,
      [otp3, USER_1],
    );
    expect(expRes.rows[0]!.r.error).toBe('otp_expired');

    // 4. Approval requires matching 2-digit code, and poll consumes atomically
    const otp4Res = await db.query<{ id: string }>(
      `INSERT INTO in_app_otps (institution_id, user_id, purpose, context_label, display_code, code_hash, approval_match_code)
       VALUES ($1, $2, 'login_verify', 'Sign-in', '', hash_otp_code('999888'), '73')
       RETURNING id`,
      [INST_ID, USER_1],
    );
    const otp4 = otp4Res.rows[0]!.id;

    expect(
      await err(as(db, USER_1, () => db.query(`SELECT approve_in_app_otp($1, '12')`, [otp4]))),
    ).toContain('invalid_match_code');

    const approved = await as(db, USER_1, () =>
      db.query<{ ok: boolean }>(`SELECT approve_in_app_otp($1, '73') AS ok`, [otp4]),
    );
    expect(approved.rows[0]!.ok).toBe(true);

    const [p1, p2] = await Promise.all([
      db.query<{ r: { ok: boolean } }>(`SELECT login_otp_poll_and_consume($1, $2) AS r`, [otp4, USER_1]),
      db.query<{ r: { ok: boolean } }>(`SELECT login_otp_poll_and_consume($1, $2) AS r`, [otp4, USER_1]),
    ]);
    expect([p1.rows[0]!.r, p2.rows[0]!.r].filter((x) => x.ok === true).length).toBe(1);

    // 5. Per-IP rate limit blocks after cap
    for (let i = 0; i < 3; i++) {
      const r = await db.query<{ ok: boolean }>(`SELECT check_otp_ip_rate_limit('203.0.113.5', 3, 120) AS ok`);
      expect(r.rows[0]!.ok).toBe(true);
    }
    const blocked = await db.query<{ ok: boolean }>(`SELECT check_otp_ip_rate_limit('203.0.113.5', 3, 120) AS ok`);
    expect(blocked.rows[0]!.ok).toBe(false);
  });
});
