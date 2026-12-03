import { describe, expect, it } from 'vitest';
import { as, err, freshDb } from './harness';

const INST_ID = '10000000-0000-0000-0000-000000000001';
const SCHOOL_ID = '20000000-0000-0000-0000-000000000001';
const DEPT_CSE = '30000000-0000-0000-0000-000000000001';

const ADMIN_ID = '00000000-0000-0000-0000-000000000001';
const FAC_1 = '00000000-0000-0000-0000-000000000010';
const FAC_2 = '00000000-0000-0000-0000-000000000011';
const STU_1 = '00000000-0000-0000-0000-000000000020';

describe('Phase 3 Faculty student edit hardening', () => {
  it('blocks faculty email/phone takeover on activated students, prevents duplicate phones, masks audit phones, and allows admin/unactivated edits', async () => {
    const db = await freshDb();
    await db.exec(`
      INSERT INTO institutions (id, name, email_domain, plan, plan_start, plan_end)
      VALUES ('${INST_ID}', 'Sanjivani University', 'sanjivani.edu.in', 'pro', CURRENT_DATE, (CURRENT_DATE + interval '30 days')::date);
      INSERT INTO schools (id, institution_id, name) VALUES ('${SCHOOL_ID}', '${INST_ID}', 'SET');
      INSERT INTO departments (id, institution_id, school_id, code, name) VALUES ('${DEPT_CSE}', '${INST_ID}', '${SCHOOL_ID}', 'CSE', 'CSE');

      INSERT INTO invites (email, institution_id, role, full_name, school_id, department_id, roll_no) VALUES
        ('admin@elzeo.in', NULL, 'super_admin', 'Super Admin', NULL, NULL, NULL),
        ('fac1@sanjivani.edu.in', '${INST_ID}', 'faculty', 'Faculty One', '${SCHOOL_ID}', '${DEPT_CSE}', NULL),
        ('fac2@sanjivani.edu.in', '${INST_ID}', 'faculty', 'Faculty Two', '${SCHOOL_ID}', '${DEPT_CSE}', NULL),
        ('stu1@sanjivani.edu.in', '${INST_ID}', 'student', 'Student One', '${SCHOOL_ID}', '${DEPT_CSE}', '2301001');

      INSERT INTO auth.users (id, email) VALUES
        ('${ADMIN_ID}', 'admin@elzeo.in'),
        ('${FAC_1}', 'fac1@sanjivani.edu.in'),
        ('${FAC_2}', 'fac2@sanjivani.edu.in'),
        ('${STU_1}', 'stu1@sanjivani.edu.in');

      UPDATE profiles SET phone = '+919876543210' WHERE id = '${FAC_1}';
    `);

    const courseId = await as(db, FAC_1, () =>
      db
        .query<{ id: string }>(
          `SELECT create_course('CSL-101', 'C Lab', '0-0-2-1', 'B.Tech', 'IV', 'SY-B', '2026-27', $1) AS id`,
          [DEPT_CSE],
        )
        .then((r) => r.rows[0]!.id),
    );

    const batchId = await db
      .query<{ id: string }>(
        `INSERT INTO batches (institution_id, course_id, name, class_code)
         VALUES ($1, $2, 'Batch A', 'CODEA1') RETURNING id`,
        [INST_ID, courseId],
      )
      .then((r) => r.rows[0]!.id);

    const enrId = await db
      .query<{ id: string }>(
        `INSERT INTO enrollments (institution_id, course_id, batch_id, student_id)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [INST_ID, courseId, batchId, STU_1],
      )
      .then((r) => r.rows[0]!.id);

    // Non-course faculty cannot edit
    expect(
      await err(
        db.query(
          `SELECT update_course_student_records($1, $2, $3, NULL, 'Hack', '999', 'stu1@sanjivani.edu.in', NULL, false, false)`,
          [FAC_2, courseId, enrId],
        ),
      ),
    ).toContain('forbidden');

    // Faculty cannot change email of activated student
    expect(
      await err(
        db.query(
          `SELECT update_course_student_records($1, $2, $3, NULL, 'Student One', '2301001', 'attacker@gmail.com', NULL, false, true)`,
          [FAC_1, courseId, enrId],
        ),
      ),
    ).toContain('activated_student_email_forbidden');

    // Faculty cannot change phone of activated student
    expect(
      await err(
        db.query(
          `SELECT update_course_student_records($1, $2, $3, NULL, 'Student One', '2301001', 'stu1@sanjivani.edu.in', '+919000011111', true, true)`,
          [FAC_1, courseId, enrId],
        ),
      ),
    ).toContain('activated_student_phone_forbidden');

    // Faculty cannot attach their own / another user's phone even to an unactivated student
    expect(
      await err(
        db.query(
          `SELECT update_course_student_records($1, $2, $3, NULL, 'Student One', '2301001', 'stu1@sanjivani.edu.in', '+919876543210', true, false)`,
          [FAC_1, courseId, enrId],
        ),
      ),
    ).toContain('phone_already_in_use');

    // Faculty CAN update name & roll_no of activated student
    await db.query(
      `SELECT update_course_student_records($1, $2, $3, NULL, 'Student One Renamed', '2301999', 'stu1@sanjivani.edu.in', NULL, false, true)`,
      [FAC_1, courseId, enrId],
    );

    // Unactivated student phone update masks phone in audit_log
    await db.query(
      `SELECT update_course_student_records($1, $2, $3, NULL, 'Student One Renamed', '2301999', 'stu1@sanjivani.edu.in', '+919111122222', true, false)`,
      [FAC_1, courseId, enrId],
    );
    const auditRow = await db.query<{ detail: { new_phone_masked: string; old_phone_masked: string | null } }>(
      `SELECT detail FROM audit_log WHERE action = 'faculty_update_course_student' ORDER BY at DESC LIMIT 1`,
    );
    expect(auditRow.rows[0]!.detail.new_phone_masked).toBe('*********2222');

    // Super admin CAN update email of activated student
    await db.query(
      `SELECT update_course_student_records($1, $2, $3, NULL, 'Student One Renamed', '2301999', 'stu1.new@sanjivani.edu.in', NULL, false, true)`,
      [ADMIN_ID, courseId, enrId],
    );
    const profRow = await db.query<{ email: string }>(`SELECT email FROM profiles WHERE id = $1`, [STU_1]);
    expect(profRow.rows[0]!.email).toBe('stu1.new@sanjivani.edu.in');

    // revoke_user_sessions executes cleanly
    await db.query(`SELECT revoke_user_sessions($1)`, [STU_1]);
  });
});
