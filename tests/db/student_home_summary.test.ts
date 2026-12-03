import { describe, expect, it } from 'vitest';
import { as, freshDb } from './harness';

const INST = '10000000-0000-0000-0000-000000000001';
const SCHOOL = '20000000-0000-0000-0000-000000000001';
const DEPT = '30000000-0000-0000-0000-000000000001';
const FAC = '00000000-0000-0000-0000-000000000010';
const STU_1 = '00000000-0000-0000-0000-000000000020';
const STU_2 = '00000000-0000-0000-0000-000000000021';
const COURSE_1 = '40000000-0000-0000-0000-000000000001';
const COURSE_2 = '40000000-0000-0000-0000-000000000002';
const BATCH_1 = '50000000-0000-0000-0000-000000000001';
const BATCH_2 = '50000000-0000-0000-0000-000000000002';
const SESS_1 = '60000000-0000-0000-0000-000000000001';
const SESS_2 = '60000000-0000-0000-0000-000000000002';
const Q_1 = '70000000-0000-0000-0000-000000000001';
const RUN_1 = '80000000-0000-0000-0000-000000000001';

describe('Phase 2 student_home_summary RPC', () => {
  it('returns only the calling student data without source code and rejects non-student roles', async () => {
    const db = await freshDb();
    await db.exec(`
      INSERT INTO institutions (id, name, email_domain, plan, plan_start, plan_end)
      VALUES ('${INST}', 'Sanjivani University', 'sanjivani.edu.in', 'pro', CURRENT_DATE, (CURRENT_DATE + interval '30 days')::date)
      ON CONFLICT (id) DO NOTHING;

      INSERT INTO schools (id, institution_id, name) VALUES ('${SCHOOL}', '${INST}', 'SET') ON CONFLICT DO NOTHING;
      INSERT INTO departments (id, institution_id, school_id, code, name) VALUES ('${DEPT}', '${INST}', '${SCHOOL}', 'CSE', 'CSE') ON CONFLICT DO NOTHING;

      INSERT INTO invites (email, institution_id, role, full_name, school_id, department_id, roll_no) VALUES
        ('fac@sanjivani.edu.in', '${INST}', 'faculty', 'Fac', '${SCHOOL}', '${DEPT}', NULL),
        ('stu1@sanjivani.edu.in', '${INST}', 'student', 'Stu 1', '${SCHOOL}', '${DEPT}', '101'),
        ('stu2@sanjivani.edu.in', '${INST}', 'student', 'Stu 2', '${SCHOOL}', '${DEPT}', '102');

      INSERT INTO auth.users (id, email) VALUES
        ('${FAC}', 'fac@sanjivani.edu.in'),
        ('${STU_1}', 'stu1@sanjivani.edu.in'),
        ('${STU_2}', 'stu2@sanjivani.edu.in');

      INSERT INTO courses (id, institution_id, department_id, faculty_id, code, title, ltpc, programme, semester, section, academic_year)
      VALUES
        ('${COURSE_1}', '${INST}', '${DEPT}', '${FAC}', 'CSL-101', 'C Lab', '0-0-2-1', 'B.Tech', '1', 'A', '2026-27'),
        ('${COURSE_2}', '${INST}', '${DEPT}', '${FAC}', 'CSL-102', 'DS Lab', '0-0-2-1', 'B.Tech', '2', 'A', '2026-27');

      INSERT INTO batches (id, course_id, institution_id, name, class_code, slot, room, staff)
      VALUES
        ('${BATCH_1}', '${COURSE_1}', '${INST}', 'Batch A', 'ABC111', 'Mon 10:00', 'Lab 1', 'TA'),
        ('${BATCH_2}', '${COURSE_2}', '${INST}', 'Batch A', 'ABC222', 'Tue 10:00', 'Lab 2', 'TA');

      INSERT INTO enrollments (course_id, batch_id, institution_id, student_id)
      VALUES
        ('${COURSE_1}', '${BATCH_1}', '${INST}', '${STU_1}'),
        ('${COURSE_2}', '${BATCH_2}', '${INST}', '${STU_2}');

      INSERT INTO sessions (id, course_id, institution_id, n, topic, status, scheduled_date)
      VALUES
        ('${SESS_1}', '${COURSE_1}', '${INST}', 1, 'Loops', 'active', CURRENT_DATE),
        ('${SESS_2}', '${COURSE_2}', '${INST}', 1, 'Trees', 'active', CURRENT_DATE);

      INSERT INTO questions (id, course_id, session_id, institution_id, title, statement, starter_code)
      VALUES ('${Q_1}', '${COURSE_1}', '${SESS_1}', '${INST}', 'Sum', 'Sum two numbers', '{}'::jsonb);

      INSERT INTO session_questions (session_id, institution_id, slot, question_id)
      VALUES ('${SESS_1}', '${INST}', 1, '${Q_1}');

      INSERT INTO session_runs (id, institution_id, session_id, batch_id, attendance_done)
      VALUES ('${RUN_1}', '${INST}', '${SESS_1}', '${BATCH_1}', true);

      INSERT INTO attendance (institution_id, session_run_id, student_id, state)
      VALUES ('${INST}', '${RUN_1}', '${STU_1}', 'present');

      INSERT INTO submissions (institution_id, course_id, session_id, session_run_id, student_id, question_id, context, mode, lang, code, visible_passed, visible_total, hidden_passed, hidden_total)
      VALUES ('${INST}', '${COURSE_1}', '${SESS_1}', '${RUN_1}', '${STU_1}', '${Q_1}', 'lab', 'submit', 'c', 'SECRET_SOURCE_CODE', 2, 2, 3, 3);
    `);

    const stu1Res = await as(db, STU_1, () =>
      db.query<{
        student_home_summary: {
          courses: Array<{ code: string }>;
          submissions: Array<Record<string, unknown>>;
        };
      }>(`SELECT public.student_home_summary()`),
    );
    const summary = stu1Res.rows[0]!.student_home_summary;
    expect(summary.courses).toHaveLength(1);
    expect(summary.courses[0]!.code).toBe('CSL-101');
    expect(summary.submissions).toHaveLength(1);
    expect(summary.submissions[0]!.code).toBeUndefined();
    expect(summary.submissions[0]!.visible_passed).toBe(2);

    // Faculty cannot call student_home_summary
    await expect(
      as(db, FAC, () => db.query(`SELECT public.student_home_summary()`)),
    ).rejects.toThrow(/forbidden/);

    // Unauthenticated caller cannot call student_home_summary
    await expect(
      as(db, null, () => db.query(`SELECT public.student_home_summary()`)),
    ).rejects.toThrow(/forbidden|permission denied/);
  });
});
