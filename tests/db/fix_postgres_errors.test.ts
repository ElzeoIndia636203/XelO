import { describe, expect, it } from 'vitest';
import { as, freshDb } from './harness';

const INST = '10000000-0000-0000-0000-000000000001';
const SCHOOL = '20000000-0000-0000-0000-000000000001';
const DEPT = '30000000-0000-0000-0000-000000000001';
const HOD = '00000000-0000-0000-0000-000000000009';
const FAC = '00000000-0000-0000-0000-000000000010';
const STU = '00000000-0000-0000-0000-000000000020';
const COURSE = '40000000-0000-0000-0000-000000000001';
const BATCH = '41000000-0000-0000-0000-000000000001';
const SESSION_1 = '50000000-0000-0000-0000-000000000001';

describe('0125 fix ambiguous id and session title', () => {
  it('runs list_hierarchy_contacts and faculty_calendar_sessions without SQL errors', async () => {
    const db = await freshDb();

    await db.exec(`
      INSERT INTO institutions (id, name, email_domain, plan, plan_start, plan_end)
      VALUES ('${INST}', 'Inst', 'inst.edu.in', 'pro', CURRENT_DATE, (CURRENT_DATE + 30)::date)
      ON CONFLICT (id) DO NOTHING;
      INSERT INTO schools (id, institution_id, name) VALUES ('${SCHOOL}', '${INST}', 'S1');
      INSERT INTO departments (id, school_id, institution_id, code, name) VALUES ('${DEPT}', '${SCHOOL}', '${INST}', 'CSE', 'CSE');
      INSERT INTO invites (email, institution_id, role, full_name, school_id, department_id, roll_no) VALUES
        ('hod@inst.edu.in', '${INST}', 'hod', 'Hod', '${SCHOOL}', '${DEPT}', NULL),
        ('fac@inst.edu.in', '${INST}', 'faculty', 'Fac', '${SCHOOL}', '${DEPT}', NULL),
        ('stu@inst.edu.in', '${INST}', 'student', 'Stu', '${SCHOOL}', '${DEPT}', '101');
      INSERT INTO auth.users (id, email) VALUES
        ('${HOD}', 'hod@inst.edu.in'),
        ('${FAC}', 'fac@inst.edu.in'),
        ('${STU}', 'stu@inst.edu.in');
      INSERT INTO courses (id, institution_id, department_id, faculty_id, code, title, ltpc, programme, semester, academic_year, section)
      VALUES ('${COURSE}', '${INST}', '${DEPT}', '${FAC}', 'CS101', 'Prog', '0-0-4-2', 'B.Tech', 'III', '2026-27', 'A');
      INSERT INTO batches (id, institution_id, course_id, name, class_code) VALUES ('${BATCH}', '${INST}', '${COURSE}', 'B1', 'B1CODE');
      INSERT INTO enrollments (institution_id, course_id, batch_id, student_id) VALUES ('${INST}', '${COURSE}', '${BATCH}', '${STU}');
      INSERT INTO sessions (id, institution_id, course_id, n, topic, scheduled_date, status)
      VALUES ('${SESSION_1}', '${INST}', '${COURSE}', 1, 'Pointers & Arrays', CURRENT_DATE, 'draft');
    `);

    const facContacts = await as(db, FAC, () =>
      db.query<{ id: string; role: string; relation: string }>(
        `SELECT id, role, relation FROM public.list_hierarchy_contacts()`,
      ),
    );
    expect(facContacts.rows.some((r) => r.id === HOD && r.relation === 'superior')).toBe(true);
    expect(facContacts.rows.some((r) => r.id === STU && r.relation === 'subordinate')).toBe(true);

    const stuContacts = await as(db, STU, () =>
      db.query<{ id: string; role: string; relation: string }>(
        `SELECT id, role, relation FROM public.list_hierarchy_contacts()`,
      ),
    );
    expect(stuContacts.rows.some((r) => r.id === FAC && r.relation === 'superior')).toBe(true);

    const hodContacts = await as(db, HOD, () =>
      db.query<{ id: string; role: string; relation: string }>(
        `SELECT id, role, relation FROM public.list_hierarchy_contacts()`,
      ),
    );
    expect(hodContacts.rows.some((r) => r.id === FAC && r.relation === 'subordinate')).toBe(true);

    const facCalendar = await as(db, FAC, () =>
      db.query<{ session_id: string; session_title: string }>(
        `SELECT session_id, session_title FROM public.faculty_calendar_sessions('${FAC}')`,
      ),
    );
    expect(facCalendar.rows).toEqual([
      { session_id: SESSION_1, session_title: 'Pointers & Arrays' },
    ]);

    const hodViewCalendar = await as(db, HOD, () =>
      db.query<{ session_id: string; session_title: string }>(
        `SELECT session_id, session_title FROM public.faculty_calendar_sessions('${FAC}')`,
      ),
    );
    expect(hodViewCalendar.rows).toEqual([
      { session_id: SESSION_1, session_title: 'Pointers & Arrays' },
    ]);
  });
});
