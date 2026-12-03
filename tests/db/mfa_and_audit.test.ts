import { describe, expect, it } from 'vitest';
import { as, freshDb } from './harness';

const INST = '10000000-0000-0000-0000-000000000001';
const SCHOOL = '20000000-0000-0000-0000-000000000001';
const DEPT = '30000000-0000-0000-0000-000000000001';

const SUPER_ADMIN = '00000000-0000-0000-0000-000000000001';
const COE = '00000000-0000-0000-0000-000000000002';
const FAC = '00000000-0000-0000-0000-000000000010';
const STU = '00000000-0000-0000-0000-000000000020';

describe('Phase 6 MFA (require_aal2) and audit_log integrity', () => {
  it('enforces aal2 when mfa_required_roles is enabled and keeps audit_log append-only', async () => {
    const db = await freshDb();

    await db.exec(`
      INSERT INTO institutions (id, name, email_domain, plan, plan_start, plan_end)
      VALUES ('${INST}', 'Inst One', 'inst1.edu.in', 'pro', CURRENT_DATE, (CURRENT_DATE + 30)::date)
      ON CONFLICT (id) DO NOTHING;

      INSERT INTO schools (id, institution_id, name) VALUES ('${SCHOOL}', '${INST}', 'School 1');
      INSERT INTO departments (id, school_id, institution_id, code, name) VALUES ('${DEPT}', '${SCHOOL}', '${INST}', 'CSE', 'CSE');

      INSERT INTO invites (email, institution_id, role, full_name, school_id, department_id, roll_no) VALUES
        ('admin@elzeo.in', NULL, 'super_admin', 'Super Admin', NULL, NULL, NULL),
        ('coe@inst1.edu.in', '${INST}', 'coe', 'CoE', '${SCHOOL}', '${DEPT}', NULL),
        ('fac@inst1.edu.in', '${INST}', 'faculty', 'Faculty', '${SCHOOL}', '${DEPT}', NULL),
        ('stu@inst1.edu.in', '${INST}', 'student', 'Student', '${SCHOOL}', '${DEPT}', '101');

      INSERT INTO auth.users (id, email) VALUES
        ('${SUPER_ADMIN}', 'admin@elzeo.in'),
        ('${COE}', 'coe@inst1.edu.in'),
        ('${FAC}', 'fac@inst1.edu.in'),
        ('${STU}', 'stu@inst1.edu.in');

      UPDATE public.app_security_config
      SET value = 'super_admin,coe,dean,vc,hod'
      WHERE key = 'mfa_required_roles';
    `);

    // CoE at aal1 is blocked on set_min_attendance
    await expect(
      as(db, COE, () => db.query(`SELECT public.set_min_attendance(80)`)),
    ).rejects.toThrow(/mfa_required/i);

    // CoE at aal2 succeeds
    await as(db, COE, async () => {
      await db.query(`SELECT set_config('request.jwt.claim.aal', 'aal2', true)`);
      await db.query(`SELECT public.set_min_attendance(80)`);
    });

    // Super admin at aal1 is blocked on admin_set_active
    await expect(
      as(db, SUPER_ADMIN, () => db.query(`SELECT public.admin_set_active('${STU}'::uuid, false)`)),
    ).rejects.toThrow(/mfa_required/i);

    // Super admin at aal2 succeeds
    await as(db, SUPER_ADMIN, async () => {
      await db.query(`SELECT set_config('request.jwt.claim.aal', 'aal2', true)`);
      await db.query(`SELECT public.admin_set_active('${STU}'::uuid, false)`);
    });

    // Faculty & student are unaffected by require_aal2
    await as(db, FAC, () => db.query(`SELECT public.require_aal2()`));
    await as(db, STU, () => db.query(`SELECT public.require_aal2()`));

    // audit_client_event logs mfa_enrolled & report_exported for staff, rejects student report_exported
    await as(db, FAC, () =>
      db.query(`SELECT public.audit_client_event('report_exported', 'course', 'c1', '{}'::jsonb)`),
    );
    await expect(
      as(db, STU, () =>
        db.query(`SELECT public.audit_client_event('report_exported', 'course', 'c1', '{}'::jsonb)`),
      ),
    ).rejects.toThrow(/forbidden/i);

    // audit_log cannot be updated or deleted by authenticated
    await expect(
      as(db, SUPER_ADMIN, () => db.query(`DELETE FROM public.audit_log`)),
    ).rejects.toThrow(/permission denied|audit_immutable/i);

    await expect(
      as(db, SUPER_ADMIN, () => db.query(`UPDATE public.audit_log SET action = 'tampered'`)),
    ).rejects.toThrow(/permission denied|audit_immutable/i);
  });
});
