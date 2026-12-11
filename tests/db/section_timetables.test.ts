import type { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { as, freshDb } from './harness';

const INST_ID = '10000000-0000-0000-0000-000000000001';
const SCHOOL_ID = '20000000-0000-0000-0000-000000000001';
const DEPT_CSE = '30000000-0000-0000-0000-000000000001';

const FAC_1 = '00000000-0000-0000-0000-000000000010';
const HOD_1 = '00000000-0000-0000-0000-000000000012';
const STU_SYB = '00000000-0000-0000-0000-000000000020';
const STU_SYA = '00000000-0000-0000-0000-000000000021';

async function setupSectionData(db: PGlite) {
  await db.exec(`
    INSERT INTO institutions (id, name, email_domain, plan, plan_start, plan_end)
    VALUES ('${INST_ID}', 'Sanjivani University', 'sanjivani.edu.in', 'pro', CURRENT_DATE, (CURRENT_DATE + interval '30 days')::date);
    INSERT INTO schools (id, institution_id, name) VALUES ('${SCHOOL_ID}', '${INST_ID}', 'SET');
    INSERT INTO departments (id, institution_id, school_id, code, name) VALUES ('${DEPT_CSE}', '${INST_ID}', '${SCHOOL_ID}', 'CSE', 'CSE');

    INSERT INTO invites (email, institution_id, role, full_name, school_id, department_id, roll_no) VALUES
      ('fac1@sanjivani.edu.in', '${INST_ID}', 'faculty', 'Dr. Hariprasad', '${SCHOOL_ID}', '${DEPT_CSE}', NULL),
      ('hod1@sanjivani.edu.in', '${INST_ID}', 'hod', 'HOD CSE', '${SCHOOL_ID}', '${DEPT_CSE}', NULL),
      ('stusyb@sanjivani.edu.in', '${INST_ID}', 'student', 'Student SYB', '${SCHOOL_ID}', '${DEPT_CSE}', '2301001'),
      ('stusya@sanjivani.edu.in', '${INST_ID}', 'student', 'Student SYA', '${SCHOOL_ID}', '${DEPT_CSE}', '2301002');

    INSERT INTO auth.users (id, email) VALUES
      ('${FAC_1}', 'fac1@sanjivani.edu.in'),
      ('${HOD_1}', 'hod1@sanjivani.edu.in'),
      ('${STU_SYB}', 'stusyb@sanjivani.edu.in'),
      ('${STU_SYA}', 'stusya@sanjivani.edu.in');
  `);

  const approvedCourseId = await as(db, FAC_1, () =>
    db
      .query<{ id: string }>(
        `SELECT create_course('CSL-101', 'C Lab', '0-0-2-1', 'B.Tech', 'IV', 'SY-B', '2026-27', $1) AS id`,
        [DEPT_CSE],
      )
      .then((r) => r.rows[0]!.id),
  );

  await as(db, FAC_1, async () => {
    const coRes = await db.query<{ id: string }>(
      `INSERT INTO course_outcomes (course_id, institution_id, code, statement, btl, unit)
       VALUES ($1, $2, 'CO1', 'Apply C fundamentals', 3, 1) RETURNING id`,
      [approvedCourseId, INST_ID],
    );
    await db.query(
      `INSERT INTO co_po_map (course_id, institution_id, co_id, po_code, level) VALUES ($1, $2, $3, 'PO1', 3)`,
      [approvedCourseId, INST_ID, coRes.rows[0]!.id],
    );
    await db.query(`SELECT submit_course_plan($1)`, [approvedCourseId]);
  });
  await as(db, HOD_1, () => db.query(`SELECT decide_course_plan($1, true, 'Approved')`, [approvedCourseId]));

  // Draft course not yet approved by HOD
  const draftCourseId = await as(db, FAC_1, () =>
    db
      .query<{ id: string }>(
        `SELECT create_course('CSL-102', 'Draft Lab', '0-0-2-1', 'B.Tech', 'IV', 'SY-B', '2026-27', $1) AS id`,
        [DEPT_CSE],
      )
      .then((r) => r.rows[0]!.id),
  );

  // Other section SY-A approved course
  const syaCourseId = await as(db, FAC_1, () =>
    db
      .query<{ id: string }>(
        `SELECT create_course('CSL-201', 'Python Lab', '0-0-2-1', 'B.Tech', 'IV', 'SY-A', '2026-27', $1) AS id`,
        [DEPT_CSE],
      )
      .then((r) => r.rows[0]!.id),
  );

  await db.exec(`
    INSERT INTO batches (id, course_id, institution_id, name, class_code, slot, room, staff) VALUES
      ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '${approvedCourseId}', '${INST_ID}', 'SY-B1', 'SYB1CODE', 'Wed 10:00', 'Lab 3', 'Faculty'),
      ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '${syaCourseId}', '${INST_ID}', 'SY-A1', 'SYA1CODE', 'Thu 10:00', 'Lab 4', 'Faculty');

    INSERT INTO enrollments (course_id, batch_id, institution_id, student_id) VALUES
      ('${approvedCourseId}', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '${INST_ID}', '${STU_SYB}'),
      ('${syaCourseId}', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '${INST_ID}', '${STU_SYA}');
  `);

  return { approvedCourseId, draftCourseId };
}

describe('Section Timetables DB & RLS (0141_section_timetables)', () => {
  it('blocks unapproved courses in timetable feed, enforces HOD approval before student visibility, and isolates sections', async () => {
    const db = await freshDb();
    const { approvedCourseId, draftCourseId } = await setupSectionData(db);

    const periods = [{ periodNo: 1, label: 'Period 1', startTime: '09:00', endTime: '09:50' }];

    // Injecting an unapproved (draft) course must be refused
    await expect(
      as(db, FAC_1, () =>
        db.query(
          `SELECT submit_staff_timetable('B.Tech · Sem IV · SY-B', 'IV', 'SY-B', $1, 1, $2::jsonb, $3::jsonb, true)`,
          [
            DEPT_CSE,
            JSON.stringify(periods),
            JSON.stringify({ 'Mon:1': { courseId: draftCourseId, subject: 'Draft Lab', kind: 'lab' } }),
          ],
        ),
      ),
    ).rejects.toThrow(/course_not_approved/);

    // Valid submit with HOD-approved course
    const ttId = await as(db, FAC_1, () =>
      db
        .query<{ id: string }>(
          `SELECT submit_staff_timetable('B.Tech · Sem IV · SY-B', 'IV', 'SY-B', $1, 1, $2::jsonb, $3::jsonb, true) AS id`,
          [
            DEPT_CSE,
            JSON.stringify(periods),
            JSON.stringify({
              'Mon:1': {
                courseId: approvedCourseId,
                courseCode: 'CSL-101',
                subject: 'CSL-101 · C Lab',
                roomOrBatch: 'Lab 3',
                kind: 'lab',
              },
            }),
          ],
        )
        .then((r) => r.rows[0]!.id),
    );
    expect(ttId).toBeTruthy();

    // Before HOD approval: student in SY-B must see 0 approved timetables
    const beforeApproval = await as(db, STU_SYB, () =>
      db.query<{ rows: unknown[] }>(`SELECT student_approved_timetables() AS rows`).then((r) => r.rows[0]!.rows),
    );
    expect(beforeApproval).toHaveLength(0);

    // Student cannot approve timetable
    await expect(
      as(db, STU_SYB, () => db.query(`SELECT decide_staff_timetable($1, true, 'Self')`, [ttId])),
    ).rejects.toThrow(/forbidden/);

    // Declining requires a remark
    await expect(
      as(db, HOD_1, () => db.query(`SELECT decide_staff_timetable($1, false, '')`, [ttId])),
    ).rejects.toThrow(/remark_required/);

    // HOD approves SY-B timetable
    await as(db, HOD_1, () =>
      db.query(`SELECT decide_staff_timetable($1, true, 'Approved for SY-B')`, [ttId]),
    );

    // SY-B student now sees the approved timetable automatically; SY-A student does NOT
    const sybAfter = await as(db, STU_SYB, () =>
      db
        .query<{ rows: Array<{ class_label: string; status: string }> }>(
          `SELECT student_approved_timetables() AS rows`,
        )
        .then((r) => r.rows[0]!.rows),
    );
    expect(sybAfter).toHaveLength(1);
    expect(sybAfter[0]!.class_label).toBe('B.Tech · Sem IV · SY-B');
    expect(sybAfter[0]!.status).toBe('approved');

    const syaAfter = await as(db, STU_SYA, () =>
      db.query<{ rows: unknown[] }>(`SELECT student_approved_timetables() AS rows`).then((r) => r.rows[0]!.rows),
    );
    expect(syaAfter).toHaveLength(0);
  });
});
