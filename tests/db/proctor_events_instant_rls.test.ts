import { describe, expect, it } from 'vitest';
import { as, freshDb } from './harness';

const INST = '10000000-0000-0000-0000-000000000001';
const SCHOOL = '20000000-0000-0000-0000-000000000001';
const DEPT = '30000000-0000-0000-0000-000000000001';
const FAC = '00000000-0000-0000-0000-000000000010';
const OTHER_FAC = '00000000-0000-0000-0000-000000000011';
const STU_1 = '00000000-0000-0000-0000-000000000020';
const STU_2 = '00000000-0000-0000-0000-000000000021';
const COURSE = '40000000-0000-0000-0000-000000000001';
const TEST_ID = '60000000-0000-0000-0000-000000000001';
const ATT_1 = '70000000-0000-0000-0000-000000000001';
const ATT_2 = '70000000-0000-0000-0000-000000000002';

describe('proctor_events RLS for instant_attempt_id', () => {
  it('allows course faculty to read instant proctor logs and restricts students to their own', async () => {
    const db = await freshDb();

    await db.exec(`
      INSERT INTO institutions (id, name, email_domain, plan, plan_start, plan_end)
      VALUES ('${INST}', 'Inst', 'inst.edu.in', 'pro', CURRENT_DATE, (CURRENT_DATE + 30)::date)
      ON CONFLICT (id) DO NOTHING;
      INSERT INTO schools (id, institution_id, name) VALUES ('${SCHOOL}', '${INST}', 'S1');
      INSERT INTO departments (id, school_id, institution_id, code, name) VALUES ('${DEPT}', '${SCHOOL}', '${INST}', 'CSE', 'CSE');
      INSERT INTO invites (email, institution_id, role, full_name, school_id, department_id, roll_no) VALUES
        ('fac@inst.edu.in', '${INST}', 'faculty', 'Fac', '${SCHOOL}', '${DEPT}', NULL),
        ('other@inst.edu.in', '${INST}', 'faculty', 'Other Fac', '${SCHOOL}', '${DEPT}', NULL),
        ('stu1@inst.edu.in', '${INST}', 'student', 'Stu 1', '${SCHOOL}', '${DEPT}', '101'),
        ('stu2@inst.edu.in', '${INST}', 'student', 'Stu 2', '${SCHOOL}', '${DEPT}', '102');
      INSERT INTO auth.users (id, email) VALUES
        ('${FAC}', 'fac@inst.edu.in'),
        ('${OTHER_FAC}', 'other@inst.edu.in'),
        ('${STU_1}', 'stu1@inst.edu.in'),
        ('${STU_2}', 'stu2@inst.edu.in');
      INSERT INTO courses (id, institution_id, department_id, faculty_id, code, title, ltpc, programme, semester, academic_year, section)
      VALUES ('${COURSE}', '${INST}', '${DEPT}', '${FAC}', 'CS101', 'Prog', '0-0-4-2', 'B.Tech', 'III', '2026-27', 'A');
      INSERT INTO instant_tests (
        id, institution_id, course_id, created_by, test_code, topic, total_marks, question_count,
        difficulty, same_duration_per_q, total_duration_minutes, pretest_marks, viva_marks,
        questions, status, active
      )
      VALUES (
        '${TEST_ID}', '${INST}', '${COURSE}', '${FAC}', 'RLS101', 'Arrays', 10, 1,
        'easy', true, 10, 0, 0, '[{"id":"q1","title":"Q1"}]'::jsonb, 'active', true
      );
      INSERT INTO instant_test_attempts (id, institution_id, test_id, student_id, prn, student_name) VALUES
        ('${ATT_1}', '${INST}', '${TEST_ID}', '${STU_1}', '101', 'Stu 1'),
        ('${ATT_2}', '${INST}', '${TEST_ID}', '${STU_2}', '102', 'Stu 2');
      INSERT INTO proctor_events (
        institution_id, instant_attempt_id, assessment_type, event_type, severity, rule_id, level, detail
      ) VALUES
        ('${INST}', '${ATT_1}', 'instant', 'tab_switch', 2, 'TAB-SWITCH', 'S2', 'Switched tab'),
        ('${INST}', '${ATT_2}', 'instant', 'tab_switch', 2, 'TAB-SWITCH', 'S2', 'Other student tab');
    `);

    const facRows = await as(db, FAC, () =>
      db.query<{ instant_attempt_id: string; rule_id: string }>(
        `SELECT instant_attempt_id, rule_id FROM public.proctor_events WHERE instant_attempt_id IN ('${ATT_1}', '${ATT_2}') ORDER BY instant_attempt_id`,
      ),
    );
    expect(facRows.rows).toHaveLength(2);
    expect(facRows.rows[0]?.rule_id).toBe('TAB-SWITCH');

    const stu1Rows = await as(db, STU_1, () =>
      db.query<{ instant_attempt_id: string }>(
        `SELECT instant_attempt_id FROM public.proctor_events WHERE instant_attempt_id IN ('${ATT_1}', '${ATT_2}')`,
      ),
    );
    expect(stu1Rows.rows).toHaveLength(1);
    expect(stu1Rows.rows[0]?.instant_attempt_id).toBe(ATT_1);

    const otherFacRows = await as(db, OTHER_FAC, () =>
      db.query<{ instant_attempt_id: string }>(
        `SELECT instant_attempt_id FROM public.proctor_events WHERE instant_attempt_id IN ('${ATT_1}', '${ATT_2}')`,
      ),
    );
    expect(otherFacRows.rows).toHaveLength(0);
  });
});
