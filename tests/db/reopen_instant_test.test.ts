import { describe, expect, it } from 'vitest';
import { as, freshDb } from './harness';

const INST = '10000000-0000-0000-0000-000000000001';
const SCHOOL = '20000000-0000-0000-0000-000000000001';
const DEPT = '30000000-0000-0000-0000-000000000001';
const FAC = '00000000-0000-0000-0000-000000000010';
const STU_1 = '00000000-0000-0000-0000-000000000020';
const STU_2 = '00000000-0000-0000-0000-000000000021';
const COURSE = '40000000-0000-0000-0000-000000000001';
const BATCH_A = '50000000-0000-0000-0000-000000000001';
const BATCH_B = '50000000-0000-0000-0000-000000000002';
const SRC_TEST = '60000000-0000-0000-0000-000000000001';

describe('faculty_reopen_instant_test_as_new', () => {
  it('reopens a finalized instant test for class/batch/students and notifies participants', async () => {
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
      INSERT INTO batches (id, institution_id, course_id, name, class_code) VALUES
        ('${BATCH_A}', '${INST}', '${COURSE}', 'Batch A', 'REO101'),
        ('${BATCH_B}', '${INST}', '${COURSE}', 'Batch B', 'REO102');
      INSERT INTO enrollments (institution_id, course_id, batch_id, student_id) VALUES
        ('${INST}', '${COURSE}', '${BATCH_A}', '${STU_1}'),
        ('${INST}', '${COURSE}', '${BATCH_B}', '${STU_2}');
      INSERT INTO instant_tests (
        id, institution_id, course_id, created_by, test_code, topic, total_marks, question_count,
        difficulty, same_duration_per_q, total_duration_minutes, pretest_marks, viva_marks,
        questions, scope_type, target_batch_ids, status, active
      )
      VALUES (
        '${SRC_TEST}', '${INST}', '${COURSE}', '${FAC}', 'LHGP4P', 'Array', 10, 1,
        'easy', true, 10, 0, 0,
        '[{"id":"q1","title":"Q1"}]'::jsonb,
        'batch', ARRAY['${BATCH_A}'::uuid], 'finalized', false
      );
    `);

    const classRes = await as(db, FAC, () =>
      db.query<{ res: { id: string; test_code: string; status: string } }>(
        `SELECT public.faculty_reopen_instant_test_as_new(
          '${SRC_TEST}', 'class', '{}'::uuid[], '{}'::uuid[], NULL, true
        ) AS res`,
      ),
    );
    const newId = classRes.rows[0]?.res.id;
    expect(newId).toBeTruthy();
    expect(classRes.rows[0]?.res.status).toBe('active');
    expect(classRes.rows[0]?.res.test_code).not.toBe('LHGP4P');

    const participants = await db.query<{ student_id: string; attendance_status: string }>(
      `SELECT student_id, attendance_status FROM public.instant_test_participants WHERE test_id = $1 ORDER BY student_id`,
      [newId],
    );
    expect(participants.rows).toHaveLength(2);
    expect(participants.rows.every((r) => r.attendance_status === 'absent')).toBe(true);

    const notifs = await db.query<{ user_id: string; kind: string; link: string }>(
      `SELECT user_id, kind, link FROM public.notifications WHERE link = $1 ORDER BY user_id`,
      [`/app/student/instant/${newId}`],
    );
    expect(notifs.rows).toHaveLength(2);
    expect(notifs.rows[0]?.kind).toBe('instant_test');

    // Also test scheduled reopen for a single student
    const schedRes = await as(db, FAC, () =>
      db.query<{ res: { id: string; status: string } }>(
        `SELECT public.faculty_reopen_instant_test_as_new(
          '${SRC_TEST}', 'students', '{}'::uuid[], ARRAY['${STU_2}'::uuid], now() + interval '1 day', false
        ) AS res`,
      ),
    );
    expect(schedRes.rows[0]?.res.status).toBe('scheduled');
  });
});
