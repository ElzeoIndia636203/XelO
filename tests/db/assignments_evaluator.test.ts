import type { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { as, freshDb } from './harness';

const INST_ID = '10000000-0000-0000-0000-000000000001';
const SCHOOL_ID = '20000000-0000-0000-0000-000000000001';
const DEPT_CSE = '30000000-0000-0000-0000-000000000001';

const FAC_1 = '00000000-0000-0000-0000-000000000010';
const HOD_1 = '00000000-0000-0000-0000-000000000012';
const STU_1 = '00000000-0000-0000-0000-000000000020';
const STU_OUT = '00000000-0000-0000-0000-000000000022';

async function setupEnv(db: PGlite) {
  await db.exec(`
    INSERT INTO institutions (id, name, email_domain, plan, plan_start, plan_end)
    VALUES ('${INST_ID}', 'Sanjivani University', 'sanjivani.edu.in', 'pro', CURRENT_DATE, (CURRENT_DATE + interval '30 days')::date);
    INSERT INTO schools (id, institution_id, name) VALUES ('${SCHOOL_ID}', '${INST_ID}', 'SET');
    INSERT INTO departments (id, institution_id, school_id, code, name) VALUES ('${DEPT_CSE}', '${INST_ID}', '${SCHOOL_ID}', 'CSE', 'CSE');

    INSERT INTO invites (email, institution_id, role, full_name, school_id, department_id, roll_no) VALUES
      ('fac1@sanjivani.edu.in', '${INST_ID}', 'faculty', 'Faculty One', '${SCHOOL_ID}', '${DEPT_CSE}', NULL),
      ('hod1@sanjivani.edu.in', '${INST_ID}', 'hod', 'HOD CSE', '${SCHOOL_ID}', '${DEPT_CSE}', NULL),
      ('stu1@sanjivani.edu.in', '${INST_ID}', 'student', 'Student One', '${SCHOOL_ID}', '${DEPT_CSE}', '2301001'),
      ('stuout@sanjivani.edu.in', '${INST_ID}', 'student', 'Student Outside', '${SCHOOL_ID}', '${DEPT_CSE}', '2301099');

    INSERT INTO auth.users (id, email) VALUES
      ('${FAC_1}', 'fac1@sanjivani.edu.in'),
      ('${HOD_1}', 'hod1@sanjivani.edu.in'),
      ('${STU_1}', 'stu1@sanjivani.edu.in'),
      ('${STU_OUT}', 'stuout@sanjivani.edu.in');
  `);

  const courseId = await as(db, FAC_1, () =>
    db
      .query<{ id: string }>(
        `SELECT create_course('CSL-201', 'Algorithms Lab', '0-0-2-1', 'B.Tech', 'IV', 'SY-A', '2026-27', $1) AS id`,
        [DEPT_CSE],
      )
      .then((r) => r.rows[0]!.id),
  );

  await as(db, FAC_1, async () => {
    const coRes = await db.query<{ id: string }>(
      `INSERT INTO course_outcomes (course_id, institution_id, code, statement, btl, unit)
       VALUES ($1, $2, 'CO1', 'Analyze recursion', 3, 1) RETURNING id`,
      [courseId, INST_ID],
    );
    await db.query(
      `INSERT INTO co_po_map (course_id, institution_id, co_id, po_code, level) VALUES ($1, $2, $3, 'PO1', 3)`,
      [courseId, INST_ID, coRes.rows[0]!.id],
    );
    await db.query(`SELECT submit_course_plan($1)`, [courseId]);
  });

  await as(db, HOD_1, () => db.query(`SELECT decide_course_plan($1, true, 'Approved')`, [courseId]));

  const batchId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  await db.exec(`
    INSERT INTO batches (id, course_id, institution_id, name, class_code, slot, room, staff) VALUES
      ('${batchId}', '${courseId}', '${INST_ID}', 'Batch A', 'BATCHA', 'Wed 10:00', 'Lab 3', 'Faculty');
    INSERT INTO enrollments (course_id, batch_id, institution_id, student_id) VALUES
      ('${courseId}', '${batchId}', '${INST_ID}', '${STU_1}');
  `);

  return { courseId };
}

describe('Assignments, Class Tests & Online Evaluator (0142)', () => {
  it('enforces class test activation gate, late submission policy, and releases evaluated marks + annotations', async () => {
    const db = await freshDb();
    const { courseId } = await setupEnv(db);

    // 1. Faculty creates a Class Test (initially inactive)
    const ctId = await as(db, FAC_1, () =>
      db
        .query<{ id: string }>(
          `INSERT INTO pdf_assignments (
             course_id, institution_id, created_by, title, kind, instructions, due_at,
             allow_late_submission, graded, co_code, questions, total_marks, class_test_active
           ) VALUES (
             $1, $2, $3, 'Class Test 1', 'class_test', 'Solve both problems and upload PDF.',
             (now() + interval '1 hour'), false, true, 'CO1',
             '[{"id":"q1","prompt":"Merge sort complexity","max_marks":5},{"id":"q2","prompt":"Binary search tree","max_marks":5}]'::jsonb,
             10, false
           ) RETURNING id`,
          [courseId, INST_ID, FAC_1],
        )
        .then((r) => r.rows[0]!.id),
    );

    // Student cannot submit while Class Test is inactive
    await expect(
      as(db, STU_1, () =>
        db.query(
          `SELECT submit_pdf_assignment_script($1, 'path/ct1.pdf', 'ct1.pdf', 'answer text')`,
          [ctId],
        ),
      ),
    ).rejects.toThrow(/test_not_active/);

    // Non-faculty cannot activate Class Test
    await expect(
      as(db, STU_1, () => db.query(`SELECT toggle_class_test_active($1, true)`, [ctId])),
    ).rejects.toThrow(/forbidden/);

    // Faculty activates Class Test -> Student submits successfully (not late)
    await as(db, FAC_1, () => db.query(`SELECT toggle_class_test_active($1, true)`, [ctId]));
    const subId = await as(db, STU_1, () =>
      db
        .query<{ id: string }>(
          `SELECT submit_pdf_assignment_script($1, 'path/ct1.pdf', 'ct1.pdf', 'merge sort O(n log n)') AS id`,
          [ctId],
        )
        .then((r) => r.rows[0]!.id),
    );
    expect(subId).toBeTruthy();

    // Outside student cannot submit
    await expect(
      as(db, STU_OUT, () =>
        db.query(
          `SELECT submit_pdf_assignment_script($1, 'path/out.pdf', 'out.pdf', 'x')`,
          [ctId],
        ),
      ),
    ).rejects.toThrow(/forbidden/);

    // 2. Late submission checks: past deadline with allow_late_submission = false vs true
    const closedAssignId = await as(db, FAC_1, () =>
      db
        .query<{ id: string }>(
          `INSERT INTO pdf_assignments (
             course_id, institution_id, created_by, title, kind, due_at, allow_late_submission, graded, total_marks
           ) VALUES (
             $1, $2, $3, 'Closed Homework', 'assignment', (now() - interval '2 hours'), false, false, 0
           ) RETURNING id`,
          [courseId, INST_ID, FAC_1],
        )
        .then((r) => r.rows[0]!.id),
    );
    await expect(
      as(db, STU_1, () =>
        db.query(`SELECT submit_pdf_assignment_script($1, 'p/a.pdf', 'a.pdf', 'txt')`, [closedAssignId]),
      ),
    ).rejects.toThrow(/deadline_passed/);

    const lateAssignId = await as(db, FAC_1, () =>
      db
        .query<{ id: string }>(
          `INSERT INTO pdf_assignments (
             course_id, institution_id, created_by, title, kind, due_at, allow_late_submission, graded, total_marks
           ) VALUES (
             $1, $2, $3, 'Late Accepted Homework', 'assignment', (now() - interval '2 hours'), true, false, 0
           ) RETURNING id`,
          [courseId, INST_ID, FAC_1],
        )
        .then((r) => r.rows[0]!.id),
    );
    const lateSubId = await as(db, STU_1, () =>
      db
        .query<{ id: string }>(
          `SELECT submit_pdf_assignment_script($1, 'p/late.pdf', 'late.pdf', 'late txt') AS id`,
          [lateAssignId],
        )
        .then((r) => r.rows[0]!.id),
    );
    const lateRow = await db
      .query<{ is_late: boolean }>(`SELECT is_late FROM pdf_assignment_submissions WHERE id = $1`, [lateSubId])
      .then((r) => r.rows[0]);
    expect(lateRow?.is_late).toBe(true);

    // 3. Online evaluator saves Q-wise marks + annotations, updates evaluated_at, prevents student tampering, and notifies student
    const annotations = JSON.stringify([{ page: 1, type: 'pen', color: '#dc2626', points: [[0.1, 0.2], [0.3, 0.4]] }]);
    const evalAt = await as(db, FAC_1, () =>
      db
        .query<{ ts: string }>(
          `SELECT save_online_evaluation($1, '{"q1":4,"q2":5}'::jsonb, 9, 'Well structured derivation.', $2::jsonb) AS ts`,
          [subId, annotations],
        )
        .then((r) => r.rows[0]!.ts),
    );
    expect(evalAt).toBeTruthy();

    // Student can see their evaluated marks & annotations, cannot re-submit once evaluated
    const stuView = await as(db, STU_1, () =>
      db
        .query<{ total_awarded: string; feedback: string; annotations: unknown[] }>(
          `SELECT total_awarded, feedback, annotations FROM pdf_assignment_submissions WHERE id = $1`,
          [subId],
        )
        .then((r) => r.rows[0]),
    );
    expect(Number(stuView?.total_awarded)).toBe(9);
    expect(stuView?.feedback).toBe('Well structured derivation.');
    expect(Array.isArray(stuView?.annotations)).toBe(true);

    await expect(
      as(db, STU_1, () =>
        db.query(`SELECT submit_pdf_assignment_script($1, 'path/new.pdf', 'new.pdf', 'tamper')`, [ctId]),
      ),
    ).rejects.toThrow(/not_editable/);
  });
});
