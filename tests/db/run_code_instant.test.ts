import { describe, expect, it } from 'vitest';
import { as, freshDb } from './harness';

const INST_ID = '10000000-0000-0000-0000-000000000001';
const SCHOOL_ID = '20000000-0000-0000-0000-000000000001';
const DEPT_CSE = '30000000-0000-0000-0000-000000000001';

const FAC_1 = '00000000-0000-0000-0000-000000000010';
const STU_1 = '00000000-0000-0000-0000-000000000020';

describe('Phase 4 run-code instant atomics & rate limiting', () => {
  it('merges concurrent question submissions atomically, preserves pretest/viva/override scores, and enforces 20/min rate limit', async () => {
    const db = await freshDb();
    await db.exec(`
      INSERT INTO institutions (id, name, email_domain, plan, plan_start, plan_end)
      VALUES ('${INST_ID}', 'Sanjivani University', 'sanjivani.edu.in', 'pro', CURRENT_DATE, (CURRENT_DATE + interval '30 days')::date);
      INSERT INTO schools (id, institution_id, name) VALUES ('${SCHOOL_ID}', '${INST_ID}', 'SET');
      INSERT INTO departments (id, institution_id, school_id, code, name) VALUES ('${DEPT_CSE}', '${INST_ID}', '${SCHOOL_ID}', 'CSE', 'CSE');
      INSERT INTO invites (email, institution_id, role, full_name, school_id, department_id, roll_no) VALUES
        ('fac1@sanjivani.edu.in', '${INST_ID}', 'faculty', 'Faculty One', '${SCHOOL_ID}', '${DEPT_CSE}', NULL),
        ('stu1@sanjivani.edu.in', '${INST_ID}', 'student', 'Student One', '${SCHOOL_ID}', '${DEPT_CSE}', '2301001');
      INSERT INTO auth.users (id, email) VALUES
        ('${FAC_1}', 'fac1@sanjivani.edu.in'),
        ('${STU_1}', 'stu1@sanjivani.edu.in');
    `);

    const courseId = await as(db, FAC_1, () =>
      db
        .query<{ id: string }>(
          `SELECT create_course('CSL-101', 'C Lab', '0-0-2-1', 'B.Tech', 'IV', 'SY-B', '2026-27', $1) AS id`,
          [DEPT_CSE],
        )
        .then((r) => r.rows[0]!.id),
    );

    const testId = await db
      .query<{ id: string }>(
        `INSERT INTO instant_tests (institution_id, course_id, created_by, test_code, topic, total_marks, question_count, difficulty, active, status)
         VALUES ($1, $2, $3, 'ATMC01', 'Pointers', 30, 2, 'easy', true, 'active')
         RETURNING id`,
        [INST_ID, courseId, FAC_1],
      )
      .then((r) => r.rows[0]!.id);

    const attId = await db
      .query<{ id: string }>(
        `INSERT INTO instant_test_attempts (
           test_id, institution_id, student_id, prn, student_name,
           pretest_score, viva_score, coding_override_score
         ) VALUES ($1, $2, $3, '2301001', 'Student One', 4.5, 5.0, NULL)
         RETURNING id`,
        [testId, INST_ID, STU_1],
      )
      .then((r) => r.rows[0]!.id);

    // Concurrent submits for q1 and q2 must both be preserved
    await Promise.all([
      db.query(`SELECT record_instant_question_submission($1, 'q1', $2::jsonb)`, [
        attId,
        JSON.stringify({ lang: 'c', code: 'q1()', marks_awarded: 8.5 }),
      ]),
      db.query(`SELECT record_instant_question_submission($1, 'q2', $2::jsonb)`, [
        attId,
        JSON.stringify({ lang: 'python', code: 'q2()', marks_awarded: 7.5 }),
      ]),
    ]);

    const row = await db.query<{
      answers: Record<string, { marks_awarded: number }>;
      coding_score: string;
      final_score: string;
    }>(`SELECT answers, coding_score::text, final_score::text FROM instant_test_attempts WHERE id = $1`, [attId]);

    expect(Object.keys(row.rows[0]!.answers).sort()).toEqual(['q1', 'q2']);
    expect(Number(row.rows[0]!.coding_score)).toBe(16);
    // 4.5 (pretest) + 16 (coding) + 5.0 (viva) = 25.5
    expect(Number(row.rows[0]!.final_score)).toBe(25.5);

    // Atomic rate limit allows exactly 20 in parallel and rejects the 21st..25th
    const rlResults = await Promise.all(
      Array.from({ length: 25 }, () =>
        db.query<{ ok: boolean }>(`SELECT check_run_code_rate_limit($1, 20, 60) AS ok`, [STU_1]),
      ),
    );
    expect(rlResults.filter((r) => r.rows[0]!.ok).length).toBe(20);
    expect(rlResults.filter((r) => !r.rows[0]!.ok).length).toBe(5);
  });
});
