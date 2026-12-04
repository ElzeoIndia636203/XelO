import { describe, expect, it } from 'vitest';
import { as, freshDb } from './harness';

const INST = '10000000-0000-0000-0000-000000000001';
const SCHOOL = '20000000-0000-0000-0000-000000000001';
const DEPT = '30000000-0000-0000-0000-000000000001';
const FAC = '00000000-0000-0000-0000-000000000010';
const STU_1 = '00000000-0000-0000-0000-000000000020';
const STU_2 = '00000000-0000-0000-0000-000000000021';
const COURSE = '40000000-0000-0000-0000-000000000001';
const BATCH = '50000000-0000-0000-0000-000000000001';

describe('Practice sets DB & RLS', () => {
  it('enforces faculty-only writes, hides hidden_tests from students, and tracks solved_count', async () => {
    const db = await freshDb();

    await db.exec(`
      INSERT INTO institutions (id, name, email_domain, plan, plan_start, plan_end)
      VALUES ('${INST}', 'Inst', 'inst.edu.in', 'pro', CURRENT_DATE, (CURRENT_DATE + 30)::date)
      ON CONFLICT (id) DO NOTHING;
      INSERT INTO schools (id, institution_id, name) VALUES ('${SCHOOL}', '${INST}', 'S1');
      INSERT INTO departments (id, school_id, institution_id, code, name) VALUES ('${DEPT}', '${SCHOOL}', '${INST}', 'CSE', 'CSE');
      INSERT INTO invites (email, institution_id, role, full_name, school_id, department_id, roll_no) VALUES
        ('fac@inst.edu.in', '${INST}', 'faculty', 'Fac', '${SCHOOL}', '${DEPT}', NULL),
        ('stu1@inst.edu.in', '${INST}', 'student', 'Stu 1', '${SCHOOL}', '${DEPT}', '101'),
        ('stu2@inst.edu.in', '${INST}', 'student', 'Stu 2', '${SCHOOL}', '${DEPT}', '102');
      INSERT INTO auth.users (id, email) VALUES
        ('${FAC}', 'fac@inst.edu.in'),
        ('${STU_1}', 'stu1@inst.edu.in'),
        ('${STU_2}', 'stu2@inst.edu.in');
      INSERT INTO courses (id, institution_id, department_id, faculty_id, code, title, ltpc, programme, semester, academic_year, section)
      VALUES ('${COURSE}', '${INST}', '${DEPT}', '${FAC}', 'CS101', 'Prog', '0-0-4-2', 'B.Tech', 'III', '2026-27', 'A');
      INSERT INTO batches (id, institution_id, course_id, name, class_code)
      VALUES ('${BATCH}', '${INST}', '${COURSE}', 'B1', 'CLS001');
      INSERT INTO enrollments (institution_id, course_id, batch_id, student_id)
      VALUES ('${INST}', '${COURSE}', '${BATCH}', '${STU_1}');
    `);

    const qs = [
      {
        id: 'pq1',
        title: 'Reverse Array',
        statement: 'Reverse an array',
        difficulty: 'easy',
        co_code: 'CO1',
        approved: false,
        visible_tests: [{ input: '3\n1 2 3', expected: '3 2 1' }],
        hidden_tests: [{ input: '2\n4 5', expected: '5 4' }],
        reference_code: 'secret_ref_code',
      },
    ];

    // Student cannot create practice set
    await expect(
      as(db, STU_1, () =>
        db.query(`SELECT public.faculty_upsert_practice_set($1, 'Arrays', 'Loops', 'CO1', ARRAY['c'], $2::jsonb, true, NULL)`, [
          COURSE,
          JSON.stringify(qs),
        ]),
      ),
    ).rejects.toThrow(/forbidden/);

    // Faculty creates unpublished practice set with unapproved question
    const created = await as(db, FAC, () =>
      db.query<{ id: string }>(
        `SELECT public.faculty_upsert_practice_set($1, 'Arrays Practice', 'Arrays', 'CO1', ARRAY['c', 'python'], $2::jsonb, false, NULL) AS id`,
        [COURSE, JSON.stringify(qs)],
      ),
    );
    const setId = created.rows[0]!.id;

    // Publishing unapproved questions fails with approval_required
    await expect(
      as(db, FAC, () => db.query(`SELECT public.faculty_toggle_practice_publish($1, true)`, [setId])),
    ).rejects.toThrow(/approval_required/);

    // Approve the question, then publish succeeds
    const approvedQs = [{ ...qs[0], approved: true }];
    await as(db, FAC, () =>
      db.query(
        `SELECT public.faculty_upsert_practice_set($1, 'Arrays Practice', 'Arrays', 'CO1', ARRAY['c', 'python'], $2::jsonb, false, $3)`,
        [COURSE, JSON.stringify(approvedQs), setId],
      ),
    );

    // Student cannot SELECT practice_sets directly (RLS)
    const directRead = await as(db, STU_1, () => db.query(`SELECT id FROM public.practice_sets`));
    expect(directRead.rows).toEqual([]);

    // Unpublished set is not visible to student
    const beforePub = await as(db, STU_1, () =>
      db.query<{ list: unknown[] }>(`SELECT public.student_list_practice_sets() AS list`),
    );
    expect(beforePub.rows[0]?.list).toEqual([]);

    // Faculty publishes set
    await as(db, FAC, () => db.query(`SELECT public.faculty_toggle_practice_publish($1, true)`, [setId]));

    // Unenrolled STU_2 cannot access set
    await expect(
      as(db, STU_2, () => db.query(`SELECT public.student_get_practice_set($1)`, [setId])),
    ).rejects.toThrow(/forbidden/);

    // Enrolled STU_1 gets sanitized set (no hidden_tests, no reference_code)
    const got = await as(db, STU_1, () =>
      db.query<{ p: { questions: Array<Record<string, unknown>> } }>(
        `SELECT public.student_get_practice_set($1) AS p`,
        [setId],
      ),
    );
    const q0 = got.rows[0]?.p.questions[0];
    expect(q0?.title).toBe('Reverse Array');
    expect(q0?.hidden_count).toBe(1);
    expect(q0).not.toHaveProperty('hidden_tests');
    expect(q0).not.toHaveProperty('reference_code');

    // Save draft and record submission via service_role
    await as(db, STU_1, () =>
      db.query(`SELECT public.student_save_practice_draft($1, 'pq1', 'c', 'int main(){}')`, [setId]),
    );
    await db.query(
      `SELECT public.record_practice_submission($1, $2, 'pq1', '{"solved":true,"hidden_passed":1,"hidden_total":1}'::jsonb)`,
      [setId, STU_1],
    );

    const prog = await as(db, FAC, () =>
      db.query<{ rows: Array<{ student_id: string; solved_count: number }> }>(
        `SELECT public.faculty_list_practice_progress($1) AS rows`,
        [setId],
      ),
    );
    expect(prog.rows[0]?.rows[0]?.solved_count).toBe(1);

    // Student cannot call record_practice_submission
    await expect(
      as(db, STU_1, () =>
        db.query(`SELECT public.record_practice_submission($1, $2, 'pq1', '{}'::jsonb)`, [setId, STU_1]),
      ),
    ).rejects.toThrow(/permission denied/i);
  });
});
