import { describe, expect, it } from 'vitest';
import { as, err, freshDb } from './harness';

const INST_ID = '10000000-0000-0000-0000-000000000001';
const SCHOOL_ID = '20000000-0000-0000-0000-000000000001';
const DEPT_CSE = '30000000-0000-0000-0000-000000000001';

const FAC_1 = '00000000-0000-0000-0000-000000000010';
const STU_1 = '00000000-0000-0000-0000-000000000020';
const STU_2 = '00000000-0000-0000-0000-000000000021';

describe('Phase 1 Server-side instant test deadlines', () => {
  it('computes total and per-question deadlines, rejects late drafts/pretest/submit, and auto-closes expired attempts', async () => {
    const db = await freshDb();
    await db.exec(`
      INSERT INTO institutions (id, name, email_domain, plan, plan_start, plan_end)
      VALUES ('${INST_ID}', 'Sanjivani University', 'sanjivani.edu.in', 'pro', CURRENT_DATE, (CURRENT_DATE + interval '30 days')::date);
      INSERT INTO schools (id, institution_id, name) VALUES ('${SCHOOL_ID}', '${INST_ID}', 'SET');
      INSERT INTO departments (id, institution_id, school_id, code, name) VALUES ('${DEPT_CSE}', '${INST_ID}', '${SCHOOL_ID}', 'CSE', 'CSE');

      INSERT INTO invites (email, institution_id, role, full_name, school_id, department_id, roll_no) VALUES
        ('fac1@sanjivani.edu.in', '${INST_ID}', 'faculty', 'Faculty One', '${SCHOOL_ID}', '${DEPT_CSE}', NULL),
        ('stu1@sanjivani.edu.in', '${INST_ID}', 'student', 'Student One', '${SCHOOL_ID}', '${DEPT_CSE}', '2301001'),
        ('stu2@sanjivani.edu.in', '${INST_ID}', 'student', 'Student Two', '${SCHOOL_ID}', '${DEPT_CSE}', '2301002');

      INSERT INTO auth.users (id, email) VALUES
        ('${FAC_1}', 'fac1@sanjivani.edu.in'),
        ('${STU_1}', 'stu1@sanjivani.edu.in'),
        ('${STU_2}', 'stu2@sanjivani.edu.in');
    `);

    const courseId = await as(db, FAC_1, () =>
      db
        .query<{ id: string }>(
          `SELECT create_course('CSL-101', 'C Lab', '0-0-2-1', 'B.Tech', 'IV', 'SY-B', '2026-27', $1) AS id`,
          [DEPT_CSE],
        )
        .then((r) => r.rows[0]!.id),
    );

    const qJson = JSON.stringify([
      {
        id: 'q1',
        title: 'Sum',
        statement: 'Add two numbers',
        marks: 10,
        visible_tests: [{ input: '1 2', expected: '3' }],
        hidden_tests: [{ input: '4 5', expected: '9' }],
      },
      {
        id: 'q2',
        title: 'Mul',
        statement: 'Multiply two numbers',
        marks: 10,
        visible_tests: [{ input: '2 3', expected: '6' }],
        hidden_tests: [{ input: '4 5', expected: '20' }],
      },
    ]);
    const preJson = JSON.stringify([
      { id: 'p1', stem: '2+2=?', options: ['3', '4'], correct_index: 1 },
    ]);

    const test1Res = await db.query<{ id: string }>(
      `INSERT INTO instant_tests (
         institution_id, course_id, created_by, test_code, topic, total_marks,
         question_count, difficulty, allowed_langs, questions, pretest_questions,
         pretest_count, pretest_marks, active, status,
         same_duration_per_q, total_duration_minutes
       ) VALUES (
         $1, $2, $3, 'DEADL1', 'Arrays', 25,
         2, 'easy', ARRAY['c','python'], $4::jsonb, $5::jsonb,
         1, 5, true, 'active',
         true, 30
       ) RETURNING id`,
      [INST_ID, courseId, FAC_1, qJson, preJson],
    );
    const test1Id = test1Res.rows[0]!.id;

    const test2Res = await db.query<{ id: string }>(
      `INSERT INTO instant_tests (
         institution_id, course_id, created_by, test_code, topic, total_marks,
         question_count, difficulty, allowed_langs, questions, active, status,
         same_duration_per_q, total_duration_minutes, question_durations
       ) VALUES (
         $1, $2, $3, 'DEADL2', 'Loops', 20,
         2, 'easy', ARRAY['c'], $4::jsonb, true, 'active',
         false, 60, '[10, 15]'::jsonb
       ) RETURNING id`,
      [INST_ID, courseId, FAC_1, qJson],
    );
    const test2Id = test2Res.rows[0]!.id;

    const att1Res = await db.query<{ id: string }>(
      `INSERT INTO instant_test_attempts (
         test_id, institution_id, student_id, prn, student_name, assigned_question_ids
       ) VALUES ($1, $2, $3, '2301001', 'Student One', ARRAY['q1', 'q2'])
       RETURNING id`,
      [test1Id, INST_ID, STU_1],
    );
    const att1Id = att1Res.rows[0]!.id;

    const att2Res = await db.query<{ id: string }>(
      `INSERT INTO instant_test_attempts (
         test_id, institution_id, student_id, prn, student_name, assigned_question_ids
       ) VALUES ($1, $2, $3, '2301001', 'Student One', ARRAY['q1', 'q2'])
       RETURNING id`,
      [test2Id, INST_ID, STU_1],
    );
    const att2Id = att2Res.rows[0]!.id;

    // Verify per-question duration sum (10 + 15 = 25 min) vs total_duration_minutes (30 min)
    const dCheck = await db.query<{ diff1: number; diff2: number }>(
      `SELECT
         extract(epoch FROM (instant_test_deadline($1) - (SELECT started_at FROM instant_test_attempts WHERE id = $1)))::int AS diff1,
         extract(epoch FROM (instant_test_deadline($2) - (SELECT started_at FROM instant_test_attempts WHERE id = $2)))::int AS diff2`,
      [att1Id, att2Id],
    );
    expect(dCheck.rows[0]!.diff1).toBe(30 * 60);
    expect(dCheck.rows[0]!.diff2).toBe(25 * 60);

    // Within deadline: draft + pretest + get payload work
    const payloadOk = await as(db, STU_1, () =>
      db
        .query<{ p: { remaining_seconds: number; deadline: string; submitted_at: string | null } }>(
          `SELECT student_get_instant_attempt($1) AS p`,
          [att1Id],
        )
        .then((r) => r.rows[0]!.p),
    );
    expect(payloadOk.remaining_seconds).toBeGreaterThan(29 * 60);
    expect(payloadOk.submitted_at).toBeNull();

    await as(db, STU_1, () =>
      db.query(`SELECT student_save_instant_draft($1, 'q1', 'c', 'int main(){}')`, [att1Id]),
    );
    await as(db, STU_1, () =>
      db.query(`SELECT student_submit_instant_pretest($1, '{"p1": 1}'::jsonb)`, [att1Id]),
    );

    // Another student cannot submit someone else's attempt
    const otherErr = await err(
      as(db, STU_2, () => db.query(`SELECT student_submit_instant_test($1)`, [att1Id])),
    );
    expect(otherErr).toContain('forbidden');

    // Expire att1 by moving started_at 31 minutes into the past
    await db.query(
      `UPDATE instant_test_attempts SET started_at = now() - interval '31 minutes' WHERE id = $1`,
      [att1Id],
    );

    const lateDraftRes = await as(db, STU_1, () =>
      db.query<{ r: { saved: boolean; reason: string } }>(
        `SELECT student_save_instant_draft($1, 'q1', 'c', 'int main(){return 0;}') AS r`,
        [att1Id],
      ),
    );
    expect(lateDraftRes.rows[0]?.r.saved).toBe(false);
    expect(lateDraftRes.rows[0]?.r.reason).toBe('already_submitted');

    expect(
      await err(
        as(db, STU_1, () =>
          db.query(`SELECT student_submit_instant_pretest($1, '{"p1": 0}'::jsonb)`, [att1Id]),
        ),
      ),
    ).toMatch(/deadline_passed|already_submitted/);

    // advance_expired_instant_questions already closed the expired attempt; student_submit_instant_test is idempotent
    const attRow = await db.query<{ submitted_at: string | null; ended_reason: string | null }>(
      `SELECT submitted_at, ended_reason FROM instant_test_attempts WHERE id = $1`,
      [att1Id],
    );
    expect(attRow.rows[0]?.submitted_at).not.toBeNull();
    expect(attRow.rows[0]?.ended_reason).toBe('time_expired');
    await as(db, STU_1, () => db.query(`SELECT student_submit_instant_test($1)`, [att1Id]));

    // Reading expired attempt auto-closes it server-side
    const payloadExpired = await as(db, STU_1, () =>
      db
        .query<{ p: { remaining_seconds: number; submitted_at: string | null; ended_reason: string | null } }>(
          `SELECT student_get_instant_attempt($1) AS p`,
          [att1Id],
        )
        .then((r) => r.rows[0]!.p),
    );
    expect(payloadExpired.remaining_seconds).toBe(0);
    expect(payloadExpired.submitted_at).not.toBeNull();
    expect(payloadExpired.ended_reason).toBe('time_expired');

    // Within deadline submit on att2 succeeds
    await as(db, STU_1, () => db.query(`SELECT student_submit_instant_test($1)`, [att2Id]));
    const att2Row = await db.query<{ submitted_at: string | null }>(
      `SELECT submitted_at FROM instant_test_attempts WHERE id = $1`,
      [att2Id],
    );
    expect(att2Row.rows[0]!.submitted_at).not.toBeNull();
  });
});
