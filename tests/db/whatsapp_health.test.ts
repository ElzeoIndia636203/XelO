import { describe, expect, it } from 'vitest';
import { as, freshDb } from './harness';

const INST = '10000000-0000-0000-0000-000000000001';
const SUPER = '00000000-0000-0000-0000-000000000001';
const FAC_1 = '00000000-0000-0000-0000-000000000010';
const STU_1 = '00000000-0000-0000-0000-000000000020';

describe('Phase 2 whatsapp_health RLS & circuit breaker', () => {
  it('allows super_admin read only, enforces 3-failure degraded threshold, and throttles alerts to 1/hr', async () => {
    const db = await freshDb();

    await db.exec(`
      INSERT INTO institutions (id, name, email_domain, plan, plan_start, plan_end)
      VALUES ('${INST}', 'Inst', 'inst.edu.in', 'pro', CURRENT_DATE, (CURRENT_DATE + 30)::date)
      ON CONFLICT (id) DO NOTHING;
      INSERT INTO invites (email, institution_id, role, full_name) VALUES
        ('super@elzeo.in', NULL, 'super_admin', 'Super Admin'),
        ('fac@inst.edu.in', '${INST}', 'faculty', 'Fac'),
        ('stu1@inst.edu.in', '${INST}', 'student', 'Stu 1');
      INSERT INTO auth.users (id, email) VALUES
        ('${SUPER}', 'super@elzeo.in'),
        ('${FAC_1}', 'fac@inst.edu.in'),
        ('${STU_1}', 'stu1@inst.edu.in');
    `);

    await db.query(`SELECT public.record_whatsapp_send_result('openwa', false, 'session_disconnected')`);
    await db.query(`SELECT public.record_whatsapp_send_result('openwa', false, 'session_disconnected')`);

    // 2 failures -> still healthy
    const r2 = await db.query<{ status: string; consecutive_failures: number }>(
      `SELECT status, consecutive_failures FROM public.whatsapp_health WHERE provider = 'openwa'`,
    );
    expect(r2.rows[0]?.status).toBe('healthy');
    expect(r2.rows[0]?.consecutive_failures).toBe(2);

    // 3rd failure -> degraded
    const r3 = await db.query<{ res: { previous_status: string; status: string; consecutive_failures: number } }>(
      `SELECT public.record_whatsapp_send_result('openwa', false, 'session_disconnected') AS res`,
    );
    expect(r3.rows[0]?.res.previous_status).toBe('healthy');
    expect(r3.rows[0]?.res.status).toBe('degraded');
    expect(r3.rows[0]?.res.consecutive_failures).toBe(3);

    // whatsapp_is_available returns false when only openwa exists and is degraded
    const avail = await db.query<{ ok: boolean }>(`SELECT public.whatsapp_is_available() AS ok`);
    expect(avail.rows[0]?.ok).toBe(false);

    // Alert throttling: first call returns true, immediate second call returns false
    const a1 = await db.query<{ ok: boolean }>(`SELECT public.mark_whatsapp_alert_sent('openwa') AS ok`);
    const a2 = await db.query<{ ok: boolean }>(`SELECT public.mark_whatsapp_alert_sent('openwa') AS ok`);
    expect(a1.rows[0]?.ok).toBe(true);
    expect(a2.rows[0]?.ok).toBe(false);

    // Success resets status to healthy and consecutive_failures to 0
    const rec = await db.query<{ res: { previous_status: string; status: string; consecutive_failures: number } }>(
      `SELECT public.record_whatsapp_send_result('openwa', true, 'ok') AS res`,
    );
    expect(rec.rows[0]?.res.previous_status).toBe('degraded');
    expect(rec.rows[0]?.res.status).toBe('healthy');
    expect(rec.rows[0]?.res.consecutive_failures).toBe(0);

    // RLS: super_admin can read, faculty/student get 0 rows, non-service_role cannot call service RPCs
    const superRows = await as(db, SUPER, () =>
      db.query<{ provider: string }>(`SELECT provider FROM public.whatsapp_health`),
    );
    expect(superRows.rows).toHaveLength(1);

    const facRows = await as(db, FAC_1, () =>
      db.query<{ provider: string }>(`SELECT provider FROM public.whatsapp_health`),
    );
    expect(facRows.rows).toEqual([]);

    const stuRows = await as(db, STU_1, () =>
      db.query<{ provider: string }>(`SELECT provider FROM public.whatsapp_health`),
    );
    expect(stuRows.rows).toEqual([]);

    await expect(
      as(db, FAC_1, () => db.query(`SELECT public.record_whatsapp_send_result('openwa', true, 'ok')`)),
    ).rejects.toThrow(/permission denied/i);
    await expect(
      as(db, STU_1, () => db.query(`SELECT public.whatsapp_is_available()`)),
    ).rejects.toThrow(/permission denied/i);
  });
});
