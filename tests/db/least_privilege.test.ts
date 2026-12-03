import { describe, expect, it } from 'vitest';
import { as, err, freshDb } from './harness';

const INST_1 = '10000000-0000-0000-0000-000000000001';
const INST_2 = '10000000-0000-0000-0000-000000000002';
const SCHOOL_1 = '20000000-0000-0000-0000-000000000001';
const SCHOOL_2 = '20000000-0000-0000-0000-000000000002';
const DEPT_1 = '30000000-0000-0000-0000-000000000001';
const DEPT_2 = '30000000-0000-0000-0000-000000000002';

const FAC_1 = '00000000-0000-0000-0000-000000000010';
const FAC_2 = '00000000-0000-0000-0000-000000000011';
const HOD_1 = '00000000-0000-0000-0000-000000000012';
const STU_1 = '00000000-0000-0000-0000-000000000020';
const STU_2 = '00000000-0000-0000-0000-000000000021';

describe('Phase 6 Least-privilege data access & column protection', () => {
  it('narrows faculty profiles/invites/approvals/subscription_requests and protects phone/whatsapp_opt_in', async () => {
    const db = await freshDb();
    await db.exec(`
      INSERT INTO institutions (id, name, email_domain, plan, plan_start, plan_end) VALUES
        ('${INST_1}', 'Inst 1', 'sanjivani.edu.in', 'pro', CURRENT_DATE, (CURRENT_DATE + interval '30 days')::date),
        ('${INST_2}', 'Inst 2', 'other.edu.in', 'pro', CURRENT_DATE, (CURRENT_DATE + interval '30 days')::date);
      INSERT INTO schools (id, institution_id, name) VALUES
        ('${SCHOOL_1}', '${INST_1}', 'SET 1'),
        ('${SCHOOL_2}', '${INST_2}', 'SET 2');
      INSERT INTO departments (id, institution_id, school_id, code, name) VALUES
        ('${DEPT_1}', '${INST_1}', '${SCHOOL_1}', 'CSE', 'CSE'),
        ('${DEPT_2}', '${INST_2}', '${SCHOOL_2}', 'CSE', 'CSE');

      INSERT INTO invites (email, institution_id, role, full_name, school_id, department_id, roll_no) VALUES
        ('fac1@sanjivani.edu.in', '${INST_1}', 'faculty', 'Fac 1', '${SCHOOL_1}', '${DEPT_1}', NULL),
        ('fac2@sanjivani.edu.in', '${INST_1}', 'faculty', 'Fac 2', '${SCHOOL_1}', '${DEPT_1}', NULL),
        ('hod1@sanjivani.edu.in', '${INST_1}', 'hod', 'HOD 1', '${SCHOOL_1}', '${DEPT_1}', NULL),
        ('stu1@sanjivani.edu.in', '${INST_1}', 'student', 'Stu 1', '${SCHOOL_1}', '${DEPT_1}', '101'),
        ('stu2@sanjivani.edu.in', '${INST_1}', 'student', 'Stu 2', '${SCHOOL_1}', '${DEPT_1}', '102');

      INSERT INTO auth.users (id, email) VALUES
        ('${FAC_1}', 'fac1@sanjivani.edu.in'),
        ('${FAC_2}', 'fac2@sanjivani.edu.in'),
        ('${HOD_1}', 'hod1@sanjivani.edu.in'),
        ('${STU_1}', 'stu1@sanjivani.edu.in'),
        ('${STU_2}', 'stu2@sanjivani.edu.in');

      UPDATE profiles SET phone = '+919876543210', whatsapp_opt_in = true WHERE id = '${STU_1}';
    `);

    const c1 = await as(db, FAC_1, () =>
      db
        .query<{ id: string }>(
          `SELECT create_course('CSL-101', 'C Lab', '0-0-2-1', 'B.Tech', 'IV', 'SY-B', '2026-27', $1) AS id`,
          [DEPT_1],
        )
        .then((r) => r.rows[0]!.id),
    );
    const c2 = await as(db, FAC_2, () =>
      db
        .query<{ id: string }>(
          `SELECT create_course('CSL-102', 'Java Lab', '0-0-2-1', 'B.Tech', 'IV', 'SY-B', '2026-27', $1) AS id`,
          [DEPT_1],
        )
        .then((r) => r.rows[0]!.id),
    );

    const b1 = await db
      .query<{ id: string }>(
        `INSERT INTO batches (institution_id, course_id, name, class_code) VALUES ($1, $2, 'A', 'CODE11') RETURNING id`,
        [INST_1, c1],
      )
      .then((r) => r.rows[0]!.id);
    const b2 = await db
      .query<{ id: string }>(
        `INSERT INTO batches (institution_id, course_id, name, class_code) VALUES ($1, $2, 'A', 'CODE22') RETURNING id`,
        [INST_1, c2],
      )
      .then((r) => r.rows[0]!.id);

    await db.query(
      `INSERT INTO enrollments (institution_id, course_id, batch_id, student_id) VALUES
       ($1, $2, $3, $4), ($1, $5, $6, $7)`,
      [INST_1, c1, b1, STU_1, c2, b2, STU_2],
    );

    await db.query(
      `INSERT INTO approvals (institution_id, object_type, object_id, approver_id, decision, content_hash) VALUES
       ($1, 'course_plan', $2, $3, 'approved', 'h1'),
       ($1, 'course_plan', $4, $3, 'approved', 'h2')`,
      [INST_1, c1, HOD_1, c2],
    );

    // 1. Faculty 1 can see own row + STU_1, NOT STU_2 or FAC_2
    const facProfiles = await as(db, FAC_1, () =>
      db.query<{ id: string }>(`SELECT id FROM profiles ORDER BY id`),
    );
    expect(facProfiles.rows.map((r) => r.id).sort()).toEqual([FAC_1, STU_1].sort());

    // 2. Direct SELECT of phone / whatsapp_opt_in by authenticated user is denied
    expect(
      await err(as(db, FAC_1, () => db.query(`SELECT phone FROM profiles WHERE id = $1`, [STU_1]))),
    ).toContain('permission denied');
    expect(
      await err(as(db, STU_1, () => db.query(`SELECT whatsapp_opt_in FROM profiles WHERE id = $1`, [STU_1]))),
    ).toContain('permission denied');

    // 3. faculty_list_course_students redacts phone and whatsapp_opt_in for faculty
    const facRoster = await as(db, FAC_1, () =>
      db.query<{ id: string; phone: string | null; whatsapp_opt_in: boolean }>(
        `SELECT id, phone, whatsapp_opt_in FROM faculty_list_course_students($1)`,
        [c1],
      ),
    );
    expect(facRoster.rows).toHaveLength(1);
    expect(facRoster.rows[0]!.phone).toBeNull();
    expect(facRoster.rows[0]!.whatsapp_opt_in).toBe(false);

    // 4. Owner can read own contact preferences via get_my_contact_preferences()
    const ownPrefs = await as(db, STU_1, () =>
      db.query<{ p: { phone: string; whatsapp_opt_in: boolean } }>(`SELECT get_my_contact_preferences() AS p`),
    );
    expect(ownPrefs.rows[0]!.p).toEqual({ phone: '+919876543210', whatsapp_opt_in: true });

    // 5. Faculty cannot read invites or subscription_requests
    const facInvites = await as(db, FAC_1, () => db.query(`SELECT id FROM invites`));
    expect(facInvites.rows).toHaveLength(0);

    const facSubReqs = await as(db, FAC_1, () => db.query(`SELECT id FROM subscription_requests`));
    expect(facSubReqs.rows).toHaveLength(0);

    // 6. Faculty can read approvals only for their own course c1, NOT c2
    const facApprovals = await as(db, FAC_1, () => db.query<{ object_id: string }>(`SELECT object_id FROM approvals`));
    expect(facApprovals.rows.map((r) => r.object_id)).toEqual([c1]);

    // 7. HOD can read institution invites and approvals
    const hodInvites = await as(db, HOD_1, () => db.query(`SELECT id FROM invites`));
    expect(hodInvites.rows.length).toBeGreaterThan(0);
    const hodApprovals = await as(db, HOD_1, () => db.query(`SELECT id FROM approvals`));
    expect(hodApprovals.rows).toHaveLength(2);
  });
});
