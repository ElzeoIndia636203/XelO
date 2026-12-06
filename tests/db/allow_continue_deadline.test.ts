import { describe, expect, it } from 'vitest';
import { as, freshDb } from './harness';

const INST = '10000000-0000-0000-0000-000000000001';
const SCHOOL = '20000000-0000-0000-0000-000000000001';
const DEPT = '30000000-0000-0000-0000-000000000001';
const FAC = '00000000-0000-0000-0000-000000000010';
const STU_1 = '00000000-0000-0000-0000-000000000020';
const COURSE = '40000000-0000-0000-0000-000000000001';
const TEST_ID = '60000000-0000-0000-0000-000000000001';
const ATT_1 = '70000000-0000-0000-0000-000000000001';

describe('faculty_allow_continue_instant_attempt deadline & unlock', () => {
  it('keeps attempt unlocked and grants remaining/grace time even if original deadline passed', async () => {
    const db = await freshDb();

    await db.exec(`
      INSERT INTO institutions (id, name, email_domain, plan, plan_start, plan_end)
      VALUES ('${INST}', 'Inst', 'inst.edu.in', 'pro', CURRENT_DATE, (CURRENT_DATE + 30)::date)
      ON CONFLICT (id) DO NOTHING;
      INSERT INTO schools (id, institution_id, name) VALUES ('${SCHOOL}', '${INST}', 'S1');
      INSERT INTO departments (id, school_id, institution_id, code, name) VALUES ('${DEPT}', '${SCHOOL}', '${INST}', 'CSE', 'CSE');
      INSERT INTO invites (email, institution_id, role, full_name, school_id, department_id, roll_no) VALUES
        ('fac@inst.edu.in', '${INST}', 'faculty', 'Fac', '${SCHOOL}', '${DEPT}', NULL),
        ('stu1@inst.edu.in', '${INST}', 'student', 'Stu 1', '${SCHOOL}', '${DEPT}', '101');
      INSERT INTO auth.users (id, email) VALUES
        ('${FAC}', 'fac@inst.edu.in'),
        ('${STU_1}', 'stu1@inst.edu.in');
      INSERT INTO courses (id, institution_id, department_id, faculty_id, code, title, ltpc, programme, semester, academic_year, section)
      VALUES ('${COURSE}', '${INST}', '${DEPT}', '${FAC}', 'CS101', 'Prog', '0-0-4-2', 'B.Tech', 'III', '2026-27', 'A');
      INSERT INTO instant_tests (
        id, institution_id, course_id, created_by, test_code, topic, total_marks, question_count,
        difficulty, same_duration_per_q, total_duration_minutes, pretest_marks, viva_marks,
        questions, status, active
      )
      VALUES (
        '${TEST_ID}', '${INST}', '${COURSE}', '${FAC}', 'CONT1', 'Array', 10, 1,
        'easy', true, 10, 0, 0, '[{"id":"q1","title":"Q1"}]'::jsonb, 'active', true
      );
      INSERT INTO instant_test_attempts (
        id, institution_id, test_id, student_id, prn, student_name,
        assigned_question_ids, current_idx, locked_idx,
        started_at, submitted_at, auto_submitted_breach, warning_count
      )
      VALUES (
        '${ATT_1}', '${INST}', '${TEST_ID}', '${STU_1}', '101', 'Stu 1',
        ARRAY['q1'], 0, ARRAY[0],
        now() - interval '25 minutes', now() - interval '18 minutes', true, 1
      );
    `);

    const countRes = await as(db, FAC, () =>
      db.query<{ c: number }>(
        `SELECT public.faculty_allow_continue_instant_attempt('${ATT_1}', 'Allowed') AS c`,
      ),
    );
    expect(countRes.rows[0]?.c).toBe(1);

    const stuPayload = await as(db, STU_1, () =>
      db.query<{
        res: {
          submitted_at: string | null;
          remaining_seconds: number;
          warning_count: number;
          progress: { current_idx: number; locked_idx: number[] };
        };
      }>(`SELECT public.student_get_instant_attempt('${ATT_1}') AS res`),
    );

    expect(stuPayload.rows[0]?.res.submitted_at).toBeNull();
    expect(stuPayload.rows[0]?.res.remaining_seconds).toBeGreaterThanOrEqual(170);
    expect(stuPayload.rows[0]?.res.warning_count).toBe(0);
    expect(stuPayload.rows[0]?.res.progress.locked_idx).not.toContain(0);

    // Also verify unlocking works when submitted_at is already NULL but locked_idx still contains 0
    await db.exec(`UPDATE public.instant_test_attempts SET locked_idx = ARRAY[0] WHERE id = '${ATT_1}';`);
    const count2 = await as(db, FAC, () =>
      db.query<{ c: number }>(
        `SELECT public.faculty_allow_continue_instant_attempt('${ATT_1}', 'Unlock Q1') AS c`,
      ),
    );
    expect(count2.rows[0]?.c).toBe(2);
    const stuPayload2 = await as(db, STU_1, () =>
      db.query<{ res: { progress: { locked_idx: number[] } } }>(
        `SELECT public.student_get_instant_attempt('${ATT_1}') AS res`,
      ),
    );
    expect(stuPayload2.rows[0]?.res.progress.locked_idx).not.toContain(0);
  });
});
