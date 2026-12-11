import type { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { as, freshDb } from './harness';

const INST_ID = '10000000-0000-0000-0000-000000000001';
const SCHOOL_ID = '20000000-0000-0000-0000-000000000001';
const DEPT_CSE = '30000000-0000-0000-0000-000000000001';

const FAC_1 = '00000000-0000-0000-0000-000000000010';
const HOD_1 = '00000000-0000-0000-0000-000000000012';
const STU_1 = '00000000-0000-0000-0000-000000000020';
const STU_2 = '00000000-0000-0000-0000-000000000021';
const STU_OUT = '00000000-0000-0000-0000-000000000022';

async function setupCourseAndSession(db: PGlite) {
  await db.exec(`
    INSERT INTO institutions (id, name, email_domain, plan, plan_start, plan_end)
    VALUES ('${INST_ID}', 'Sanjivani University', 'sanjivani.edu.in', 'pro', CURRENT_DATE, (CURRENT_DATE + interval '30 days')::date);
    INSERT INTO schools (id, institution_id, name) VALUES ('${SCHOOL_ID}', '${INST_ID}', 'SET');
    INSERT INTO departments (id, institution_id, school_id, code, name) VALUES ('${DEPT_CSE}', '${INST_ID}', '${SCHOOL_ID}', 'CSE', 'CSE');

    INSERT INTO invites (email, institution_id, role, full_name, school_id, department_id, roll_no) VALUES
      ('fac1@sanjivani.edu.in', '${INST_ID}', 'faculty', 'Faculty One', '${SCHOOL_ID}', '${DEPT_CSE}', NULL),
      ('hod1@sanjivani.edu.in', '${INST_ID}', 'hod', 'HOD CSE', '${SCHOOL_ID}', '${DEPT_CSE}', NULL),
      ('stu1@sanjivani.edu.in', '${INST_ID}', 'student', 'Student One', '${SCHOOL_ID}', '${DEPT_CSE}', '2301001'),
      ('stu2@sanjivani.edu.in', '${INST_ID}', 'student', 'Student Two', '${SCHOOL_ID}', '${DEPT_CSE}', '2301002'),
      ('stuout@sanjivani.edu.in', '${INST_ID}', 'student', 'Student Outside', '${SCHOOL_ID}', '${DEPT_CSE}', '2301099');

    INSERT INTO auth.users (id, email) VALUES
      ('${FAC_1}', 'fac1@sanjivani.edu.in'),
      ('${HOD_1}', 'hod1@sanjivani.edu.in'),
      ('${STU_1}', 'stu1@sanjivani.edu.in'),
      ('${STU_2}', 'stu2@sanjivani.edu.in'),
      ('${STU_OUT}', 'stuout@sanjivani.edu.in');
  `);

  const courseId = await as(db, FAC_1, () =>
    db
      .query<{ id: string }>(
        `SELECT create_course('CSL-101', 'Programming in C Lab', '0-0-2-1', 'B.Tech', 'IV', 'SY-B', '2026-27', $1) AS id`,
        [DEPT_CSE],
      )
      .then((r) => r.rows[0]!.id),
  );

  await as(db, FAC_1, async () => {
    const coRes = await db.query<{ id: string }>(
      `INSERT INTO course_outcomes (course_id, institution_id, code, statement, btl, unit)
       VALUES ($1, $2, 'CO1', 'Apply C fundamentals', 3, 1) RETURNING id`,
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
  const sessionId = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

  await db.exec(`
    INSERT INTO batches (id, course_id, institution_id, name, class_code, slot, room, staff) VALUES
      ('${batchId}', '${courseId}', '${INST_ID}', 'Batch A', 'BATCHA', 'Wed 10:00', 'Lab 3', 'Faculty');

    INSERT INTO enrollments (course_id, batch_id, institution_id, student_id) VALUES
      ('${courseId}', '${batchId}', '${INST_ID}', '${STU_1}'),
      ('${courseId}', '${batchId}', '${INST_ID}', '${STU_2}');

    INSERT INTO sessions (id, course_id, institution_id, n, topic, btl, status, scheduled_date)
    VALUES ('${sessionId}', '${courseId}', '${INST_ID}', 1, 'Variables & Loops', 2, 'active', CURRENT_DATE);
  `);

  return { courseId, batchId, sessionId };
}

describe('Class Attendance DB & RLS (0139_class_attendance)', () => {
  it('auto-marks present strictly > 80% portal liveness, supports manual override, and writes confirmed attendance to common portal', async () => {
    const db = await freshDb();
    const { batchId, sessionId } = await setupCourseAndSession(db);

    // Faculty starts a 100-second class attendance session (threshold >80s)
    const csId = await as(db, FAC_1, () =>
      db
        .query<{ id: string }>(`SELECT start_class_attendance($1, $2, 100) AS id`, [sessionId, batchId])
        .then((r) => r.rows[0]!.id),
    );
    expect(csId).toBeTruthy();

    // Student 1 stays live for 80s (exact 80.0% -> must remain absent because rule is > 80%)
    await as(db, STU_1, () => db.query(`SELECT record_class_liveness($1, $2, 40, 'portal')`, [sessionId, batchId]));
    await as(db, STU_1, () => db.query(`SELECT record_class_liveness($1, $2, 40, 'portal')`, [sessionId, batchId]));

    // Student 2 stays live for 85s (> 80% -> automatically present!)
    await as(db, STU_2, () => db.query(`SELECT record_class_liveness($1, $2, 45, 'engagement')`, [sessionId, batchId]));
    await as(db, STU_2, () => db.query(`SELECT record_class_liveness($1, $2, 40, 'engagement')`, [sessionId, batchId]));

    const beforeEnd = await as(db, FAC_1, () =>
      db.query<{ student_id: string; active_seconds: number; auto_state: string; final_state: string }>(
        `SELECT student_id, active_seconds, auto_state::text, final_state::text
         FROM class_attendance_entries
         WHERE session_id = $1 ORDER BY student_id`,
        [sessionId],
      ),
    );

    expect(beforeEnd.rows).toHaveLength(2);
    expect(beforeEnd.rows[0]).toMatchObject({ student_id: STU_1, active_seconds: 80, auto_state: 'absent', final_state: 'absent' });
    expect(beforeEnd.rows[1]).toMatchObject({ student_id: STU_2, active_seconds: 85, auto_state: 'present', final_state: 'present' });

    // Student 1 crosses to 82s -> immediately flips to auto_state = 'present'
    await as(db, STU_1, () => db.query(`SELECT record_class_liveness($1, $2, 2, 'portal')`, [sessionId, batchId]));
    const afterCross = await as(db, FAC_1, () =>
      db.query<{ auto_state: string }>(
        `SELECT auto_state::text FROM class_attendance_entries WHERE session_id = $1 AND student_id = $2`,
        [sessionId, STU_1],
      ),
    );
    expect(afterCross.rows[0]!.auto_state).toBe('present');

    // Faculty manually overrides Student 1 to 'late' at end of class, then confirms to common portal
    await as(db, FAC_1, () =>
      db.query(`SELECT set_class_attendance_override($1, $2, $3, 'late', 'Joined on mic check later')`, [
        sessionId,
        batchId,
        STU_1,
      ]),
    );

    const confirmedCount = await as(db, FAC_1, () =>
      db
        .query<{ c: number }>(`SELECT confirm_class_attendance($1, $2) AS c`, [sessionId, batchId])
        .then((r) => r.rows[0]!.c),
    );
    expect(confirmedCount).toBe(2);

    // Verify common `attendance` table + `session_runs` were updated
    const commonRows = await as(db, FAC_1, () =>
      db.query<{ student_id: string; state: string }>(
        `SELECT a.student_id, a.state::text
         FROM attendance a
         JOIN session_runs sr ON sr.id = a.session_run_id
         WHERE sr.session_id = $1 AND sr.batch_id = $2
         ORDER BY a.student_id`,
        [sessionId, batchId],
      ),
    );
    expect(commonRows.rows).toEqual([
      { student_id: STU_1, state: 'late' },
      { student_id: STU_2, state: 'present' },
    ]);
  });

  it('enforces RLS: students cannot read other students rows or invoke faculty attendance actions', async () => {
    const db = await freshDb();
    const { courseId, batchId, sessionId } = await setupCourseAndSession(db);

    await as(db, FAC_1, () => db.query(`SELECT start_class_attendance($1, $2, 3000)`, [sessionId, batchId]));

    // Student 1 can read only their own entry row, not Student 2's
    const stu1Read = await as(db, STU_1, () =>
      db.query<{ student_id: string }>(`SELECT student_id FROM class_attendance_entries WHERE session_id = $1`, [sessionId]),
    );
    expect(stu1Read.rows).toHaveLength(1);
    expect(stu1Read.rows[0]!.student_id).toBe(STU_1);

    // Unenrolled outsider student cannot send heartbeats
    await expect(
      as(db, STU_OUT, () => db.query(`SELECT record_class_liveness($1, $2, 15, 'portal')`, [sessionId, batchId])),
    ).rejects.toThrow(/forbidden/);

    // Student cannot call faculty start, override, confirm, or low-attendance notify RPCs
    await expect(
      as(db, STU_1, () => db.query(`SELECT start_class_attendance($1, $2, 3000)`, [sessionId, batchId])),
    ).rejects.toThrow(/forbidden/);

    await expect(
      as(db, STU_1, () => db.query(`SELECT set_class_attendance_override($1, $2, $3, 'present', 'Self')`, [sessionId, batchId, STU_1])),
    ).rejects.toThrow(/forbidden/);

    await expect(
      as(db, STU_1, () => db.query(`SELECT confirm_class_attendance($1, $2)`, [sessionId, batchId])),
    ).rejects.toThrow(/forbidden/);

    await expect(
      as(db, STU_1, () => db.query(`SELECT notify_low_attendance_students($1, ARRAY[$2::uuid], 75)`, [courseId, STU_2])),
    ).rejects.toThrow(/forbidden/);

    // Faculty sends low-attendance alert to <75% student
    const notified = await as(db, FAC_1, () =>
      db
        .query<{ c: number }>(`SELECT notify_low_attendance_students($1, ARRAY[$2::uuid], 75) AS c`, [courseId, STU_1])
        .then((r) => r.rows[0]!.c),
    );
    expect(notified).toBe(1);

    const stuNotifs = await as(db, STU_1, () =>
      db.query<{ kind: string; title: string }>(`SELECT kind, title FROM notifications WHERE user_id = $1`, [STU_1]),
    );
    expect(stuNotifs.rows.some((n) => n.kind === 'low_attendance' && n.title.includes('75%'))).toBe(true);
  });
});
