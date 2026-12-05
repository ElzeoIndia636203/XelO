/**
 * tests/db/hod_enhancements.test.ts
 * DB-layer tests for 0109 HOD portal enhancement RPCs.
 */

import type { PGlite } from '@electric-sql/pglite';
import { beforeAll, describe, expect, it } from 'vitest';
import { as, err, freshDb } from './harness';

const INST_ID = 'aa000000-0000-0000-0000-000000000001';
const SCHOOL_A = 'aa000000-0000-0000-0000-000000000010';
const DEPT_A = 'aa000000-0000-0000-0000-000000000020';
const DEPT_B = 'aa000000-0000-0000-0000-000000000021';

const HOD_A = 'bb000000-0000-0000-0000-000000000001';
const HOD_B = 'bb000000-0000-0000-0000-000000000002';
const FAC_ID = 'bb000000-0000-0000-0000-000000000003';
const S1 = 'dd000000-0000-0000-0000-000000000001';

const COURSE_ID = 'cc000000-0000-0000-0000-000000000001';
const BATCH_ID = 'cc000000-0000-0000-0000-000000000010';
const ASSESS_ID = 'cc000000-0000-0000-0000-000000000040';
const Q_ID = 'cc000000-0000-0000-0000-000000000050';
const PAPER_ID = 'cc000000-0000-0000-0000-000000000060';

let db: PGlite;

beforeAll(async () => {
  db = await freshDb();
  await db.exec(`
    INSERT INTO institutions (id, name, email_domain, min_attendance_pct)
    VALUES ('${INST_ID}', 'Test Univ', 'test.edu', 75);
    INSERT INTO schools (id, institution_id, name) VALUES ('${SCHOOL_A}', '${INST_ID}', 'Engg');
    INSERT INTO departments (id, institution_id, school_id, code, name) VALUES
      ('${DEPT_A}', '${INST_ID}', '${SCHOOL_A}', 'CS', 'CSE'),
      ('${DEPT_B}', '${INST_ID}', '${SCHOOL_A}', 'EC', 'ECE');

    INSERT INTO invites (email, institution_id, role, full_name, department_id, school_id, roll_no) VALUES
      ('hoda@test.edu', '${INST_ID}', 'hod', 'HOD A', '${DEPT_A}', '${SCHOOL_A}', NULL),
      ('hodb@test.edu', '${INST_ID}', 'hod', 'HOD B', '${DEPT_B}', '${SCHOOL_A}', NULL),
      ('fac@test.edu', '${INST_ID}', 'faculty', 'Fac A', '${DEPT_A}', '${SCHOOL_A}', NULL),
      ('s1@test.edu', '${INST_ID}', 'student', 'Stu 1', '${DEPT_A}', '${SCHOOL_A}', 'R001');

    INSERT INTO auth.users (id, email) VALUES
      ('${HOD_A}', 'hoda@test.edu'),
      ('${HOD_B}', 'hodb@test.edu'),
      ('${FAC_ID}', 'fac@test.edu'),
      ('${S1}', 's1@test.edu');

    INSERT INTO courses (id, institution_id, department_id, faculty_id, code, title, ltpc, programme, semester, section, academic_year)
    VALUES ('${COURSE_ID}', '${INST_ID}', '${DEPT_A}', '${FAC_ID}', 'CSL101', 'DS Lab', '0-0-2-1', 'B.Tech', 3, 'A', '2026-27');

    INSERT INTO batches (id, institution_id, course_id, name, class_code)
    VALUES ('${BATCH_ID}', '${INST_ID}', '${COURSE_ID}', 'Batch A', 'CSL101-A');

    INSERT INTO enrollments (institution_id, course_id, batch_id, student_id)
    VALUES ('${INST_ID}', '${COURSE_ID}', '${BATCH_ID}', '${S1}');

    INSERT INTO assessments (id, institution_id, course_id, batch_id, stage, hod_status, room, activated_at)
    VALUES ('${ASSESS_ID}', '${INST_ID}', '${COURSE_ID}', '${BATCH_ID}', 'live', 'sent', 'Lab 1', now());

    INSERT INTO questions (id, institution_id, course_id, kind, assessment_id, co_code, difficulty, title, statement, valid)
    VALUES ('${Q_ID}', '${INST_ID}', '${COURSE_ID}', 'endsem', '${ASSESS_ID}', 'CO1', 'medium', 'Reverse Linked List', 'Reverse a singly linked list', true);

    INSERT INTO test_cases (institution_id, question_id, ord, input, expected, hidden)
    VALUES
      ('${INST_ID}', '${Q_ID}', 1, '1 2', '2 1', false),
      ('${INST_ID}', '${Q_ID}', 2, 'secret_in', 'secret_out', true);

    INSERT INTO assessment_questions (institution_id, assessment_id, question_id, approved)
    VALUES ('${INST_ID}', '${ASSESS_ID}', '${Q_ID}', true);

    INSERT INTO exam_papers (id, institution_id, assessment_id, student_id, q_ids, deadline, flagged)
    VALUES ('${PAPER_ID}', '${INST_ID}', '${ASSESS_ID}', '${S1}', ARRAY['${Q_ID}']::uuid[], now() + interval '1 hour', true);

    INSERT INTO proctor_events (institution_id, paper_id, event_type, severity)
    VALUES ('${INST_ID}', '${PAPER_ID}', 'tab_switch', 2);
  `);
}, 30000);

describe('HOD enhancement RPCs (0109)', () => {
  it('hod_endsem_preview returns checks and questions without hidden test payloads', async () => {
    const res = await as(db, HOD_A, async () => {
      const r = await db.query<{ hod_endsem_preview: Record<string, unknown> }>(
        `SELECT hod_endsem_preview($1)`,
        [ASSESS_ID],
      );
      return r.rows[0]!.hod_endsem_preview;
    });
    const checks = res.checks as { selected_count: number; total_generated: number; invalid_count: number };
    expect(checks.selected_count).toBe(1);
    expect(checks.total_generated).toBe(1);
    expect(checks.invalid_count).toBe(0);
    expect(JSON.stringify(res)).not.toContain('secret_in');
    expect(JSON.stringify(res)).not.toContain('secret_out');

    expect(await err(as(db, S1, () => db.query(`SELECT hod_endsem_preview($1)`, [ASSESS_ID])))).toMatch(/forbidden/);
    expect(await err(as(db, HOD_B, () => db.query(`SELECT hod_endsem_preview($1)`, [ASSESS_ID])))).toMatch(/forbidden/);
  });

  it('hod_live_exams and hod_course_endsem_statuses return live exam stats and stage', async () => {
    const live = await as(db, HOD_A, async () => {
      const r = await db.query<{
        course_code: string;
        enrolled: number;
        started: number;
        flagged: number;
        unreviewed_events: number;
      }>(`SELECT * FROM hod_live_exams(ARRAY[$1]::uuid[])`, [COURSE_ID]);
      return r.rows;
    });
    expect(live).toHaveLength(1);
    const liveRow = live[0]!;
    expect(liveRow.course_code).toBe('CSL101');
    expect(liveRow.enrolled).toBe(1);
    expect(liveRow.started).toBe(1);
    expect(liveRow.flagged).toBe(1);
    expect(liveRow.unreviewed_events).toBe(1);

    const statuses = await as(db, HOD_A, async () => {
      const r = await db.query<{ latest_stage: string; hod_status: string; live_exam_now: boolean }>(
        `SELECT * FROM hod_course_endsem_statuses(ARRAY[$1]::uuid[])`,
        [COURSE_ID],
      );
      return r.rows;
    });
    expect(statuses).toHaveLength(1);
    const statusRow = statuses[0]!;
    expect(statusRow.latest_stage).toBe('live');
    expect(statusRow.hod_status).toBe('sent');
    expect(statusRow.live_exam_now).toBe(true);

    expect(await err(as(db, S1, () => db.query(`SELECT * FROM hod_live_exams(ARRAY[$1]::uuid[])`, [COURSE_ID])))).toMatch(/forbidden/);
  });

  it('hod_department_question_bank returns department endsem questions and enforces dept scope', async () => {
    const rows = await as(db, HOD_A, async () => {
      const r = await db.query<{ title: string; usage_count: number; approved: boolean }>(
        `SELECT * FROM hod_department_question_bank($1, NULL, NULL, 'linked')`,
        [DEPT_A],
      );
      return r.rows;
    });
    expect(rows).toHaveLength(1);
    const bankRow = rows[0]!;
    expect(bankRow.title).toBe('Reverse Linked List');
    expect(bankRow.usage_count).toBe(1);
    expect(bankRow.approved).toBe(true);

    expect(
      await err(as(db, HOD_B, () => db.query(`SELECT * FROM hod_department_question_bank($1)`, [DEPT_A]))),
    ).toMatch(/forbidden/);
    expect(
      await err(as(db, S1, () => db.query(`SELECT * FROM hod_department_question_bank($1)`, [DEPT_A]))),
    ).toMatch(/forbidden/);
  });

  it('hod_student_performance returns yearwise/coursewise summaries and student rows, enforcing scope', async () => {
    const perf = await as(db, HOD_A, async () => {
      const r = await db.query<{ hod_student_performance: Record<string, unknown> }>(
        `SELECT hod_student_performance($1, '2026-27', $2, '3')`,
        [DEPT_A, COURSE_ID],
      );
      return r.rows[0]!.hod_student_performance;
    });
    expect(perf.years).toEqual(['2026-27']);
    expect(perf.semesters).toEqual(['3']);
    const summaries = perf.course_summaries as Array<{ course_code: string; enrolled: number }>;
    expect(summaries).toHaveLength(1);
    expect(summaries[0]!.course_code).toBe('CSL101');
    expect(summaries[0]!.enrolled).toBe(1);
    const students = perf.student_rows as Array<{ roll_no: string; full_name: string }>;
    expect(students).toHaveLength(1);
    expect(students[0]!.roll_no).toBe('R001');

    expect(
      await err(as(db, HOD_B, () => db.query(`SELECT hod_student_performance($1)`, [DEPT_A]))),
    ).toMatch(/forbidden/);
    expect(
      await err(as(db, S1, () => db.query(`SELECT hod_student_performance($1)`, [DEPT_A]))),
    ).toMatch(/forbidden/);
  });
});
