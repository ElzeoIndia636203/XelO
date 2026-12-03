import { describe, expect, it } from 'vitest';
import { as, err, freshDb } from './harness';

const INST_1 = '10000000-0000-0000-0000-000000000001';
const INST_2 = '10000000-0000-0000-0000-000000000002';
const SCHOOL_1 = '20000000-0000-0000-0000-000000000001';
const SCHOOL_2 = '20000000-0000-0000-0000-000000000002';
const DEPT_1 = '30000000-0000-0000-0000-000000000001';
const DEPT_2 = '30000000-0000-0000-0000-000000000002';

const ADMIN_ID = '00000000-0000-0000-0000-000000000001';
const FAC_1 = '00000000-0000-0000-0000-000000000010';
const FAC_2 = '00000000-0000-0000-0000-000000000011';
const HOD_1 = '00000000-0000-0000-0000-000000000012';
const STU_OWN = '00000000-0000-0000-0000-000000000020';
const STU_OTHER_FAC = '00000000-0000-0000-0000-000000000021';
const STU_OTHER_INST = '00000000-0000-0000-0000-000000000022';

describe('Phase 5 Notifications target scoping & rate limit', () => {
  it('restricts faculty to enrolled students in their own courses, scopes oversight to institution, and rate-limits push', async () => {
    const db = await freshDb();
    await db.exec(`
      INSERT INTO institutions (id, name, email_domain, plan, plan_start, plan_end) VALUES
        ('${INST_1}', 'Inst One', 'sanjivani.edu.in', 'pro', CURRENT_DATE, (CURRENT_DATE + interval '30 days')::date),
        ('${INST_2}', 'Inst Two', 'other.edu.in', 'pro', CURRENT_DATE, (CURRENT_DATE + interval '30 days')::date);
      INSERT INTO schools (id, institution_id, name) VALUES
        ('${SCHOOL_1}', '${INST_1}', 'SET1'),
        ('${SCHOOL_2}', '${INST_2}', 'SET2');
      INSERT INTO departments (id, institution_id, school_id, code, name) VALUES
        ('${DEPT_1}', '${INST_1}', '${SCHOOL_1}', 'CSE', 'CSE'),
        ('${DEPT_2}', '${INST_2}', '${SCHOOL_2}', 'CSE', 'CSE');

      INSERT INTO invites (email, institution_id, role, full_name, school_id, department_id, roll_no) VALUES
        ('admin@elzeo.in', NULL, 'super_admin', 'Admin', NULL, NULL, NULL),
        ('fac1@sanjivani.edu.in', '${INST_1}', 'faculty', 'Fac 1', '${SCHOOL_1}', '${DEPT_1}', NULL),
        ('fac2@sanjivani.edu.in', '${INST_1}', 'faculty', 'Fac 2', '${SCHOOL_1}', '${DEPT_1}', NULL),
        ('hod1@sanjivani.edu.in', '${INST_1}', 'hod', 'HOD 1', '${SCHOOL_1}', '${DEPT_1}', NULL),
        ('stu1@sanjivani.edu.in', '${INST_1}', 'student', 'Stu Own', '${SCHOOL_1}', '${DEPT_1}', '101'),
        ('stu2@sanjivani.edu.in', '${INST_1}', 'student', 'Stu Other Fac', '${SCHOOL_1}', '${DEPT_1}', '102'),
        ('stu3@other.edu.in', '${INST_2}', 'student', 'Stu Other Inst', '${SCHOOL_2}', '${DEPT_2}', '201');

      INSERT INTO auth.users (id, email) VALUES
        ('${ADMIN_ID}', 'admin@elzeo.in'),
        ('${FAC_1}', 'fac1@sanjivani.edu.in'),
        ('${FAC_2}', 'fac2@sanjivani.edu.in'),
        ('${HOD_1}', 'hod1@sanjivani.edu.in'),
        ('${STU_OWN}', 'stu1@sanjivani.edu.in'),
        ('${STU_OTHER_FAC}', 'stu2@sanjivani.edu.in'),
        ('${STU_OTHER_INST}', 'stu3@other.edu.in');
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
      [INST_1, c1, b1, STU_OWN, c2, b2, STU_OTHER_FAC],
    );

    // Faculty 1 only gets STU_OWN, never STU_OTHER_FAC or STU_OTHER_INST
    const facTargets = await db.query<{ ids: string[] }>(
      `SELECT filter_push_target_users($1, ARRAY[$2::uuid, $3::uuid, $4::uuid]) AS ids`,
      [FAC_1, STU_OWN, STU_OTHER_FAC, STU_OTHER_INST],
    );
    expect(facTargets.rows[0]!.ids).toEqual([STU_OWN]);

    // HOD 1 gets same-institution students only, never STU_OTHER_INST
    const hodTargets = await db.query<{ ids: string[] }>(
      `SELECT filter_push_target_users($1, ARRAY[$2::uuid, $3::uuid, $4::uuid]) AS ids`,
      [HOD_1, STU_OWN, STU_OTHER_FAC, STU_OTHER_INST],
    );
    expect(hodTargets.rows[0]!.ids.sort()).toEqual([STU_OWN, STU_OTHER_FAC].sort());

    // Student cannot target anyone
    expect(
      await err(
        db.query(`SELECT filter_push_target_users($1, ARRAY[$2::uuid])`, [STU_OWN, STU_OWN]),
      ),
    ).toContain('forbidden');

    // Push rate limit blocks after cap
    for (let i = 0; i < 3; i++) {
      const ok = await db.query<{ ok: boolean }>(`SELECT check_push_rate_limit($1, 3, 60) AS ok`, [FAC_1]);
      expect(ok.rows[0]!.ok).toBe(true);
    }
    const over = await db.query<{ ok: boolean }>(`SELECT check_push_rate_limit($1, 3, 60) AS ok`, [FAC_1]);
    expect(over.rows[0]!.ok).toBe(false);
  });
});
