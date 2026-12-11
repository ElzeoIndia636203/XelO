import type { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { as, freshDb } from './harness';

const INST_ID = '10000000-0000-0000-0000-000000000001';
const SCHOOL_ID = '20000000-0000-0000-0000-000000000001';
const DEPT_CSE = '30000000-0000-0000-0000-000000000001';

const FAC_1 = '00000000-0000-0000-0000-000000000010';
const HOD_1 = '00000000-0000-0000-0000-000000000012';
const DEAN_1 = '00000000-0000-0000-0000-000000000014';
const STU_1 = '00000000-0000-0000-0000-000000000020';

async function seedHierarchy(db: PGlite) {
  await db.exec(`
    INSERT INTO institutions (id, name, email_domain, plan, plan_start, plan_end)
    VALUES ('${INST_ID}', 'Sanjivani University', 'sanjivani.edu.in', 'pro', CURRENT_DATE, (CURRENT_DATE + interval '30 days')::date);
    INSERT INTO schools (id, institution_id, name) VALUES ('${SCHOOL_ID}', '${INST_ID}', 'School of Engineering');
    INSERT INTO departments (id, institution_id, school_id, code, name) VALUES ('${DEPT_CSE}', '${INST_ID}', '${SCHOOL_ID}', 'CSE', 'Computer Science & Engineering');

    INSERT INTO invites (email, institution_id, role, full_name, school_id, department_id, roll_no) VALUES
      ('fac1@sanjivani.edu.in', '${INST_ID}', 'faculty', 'Dr. Hariprasad', '${SCHOOL_ID}', '${DEPT_CSE}', NULL),
      ('hod1@sanjivani.edu.in', '${INST_ID}', 'hod', 'Dr. A. K. HOD', '${SCHOOL_ID}', '${DEPT_CSE}', NULL),
      ('dean1@sanjivani.edu.in', '${INST_ID}', 'dean', 'Dr. R. K. Dean', '${SCHOOL_ID}', NULL, NULL),
      ('stu1@sanjivani.edu.in', '${INST_ID}', 'student', 'Pratik Thorat', '${SCHOOL_ID}', '${DEPT_CSE}', '2126PMIM1039');

    INSERT INTO auth.users (id, email) VALUES
      ('${FAC_1}', 'fac1@sanjivani.edu.in'),
      ('${HOD_1}', 'hod1@sanjivani.edu.in'),
      ('${DEAN_1}', 'dean1@sanjivani.edu.in'),
      ('${STU_1}', 'stu1@sanjivani.edu.in');

    UPDATE schools SET dean_id = '${DEAN_1}' WHERE id = '${SCHOOL_ID}';
  `);
}

describe('Faculty profile, verification & timetable DB (0140_faculty_profile_and_timetable)', () => {
  it('resolves Department, Dean, and automatic Reporting Authority (HOD) and validates official email & mobile OTP', async () => {
    const db = await freshDb();
    await seedHierarchy(db);

    const hier = await as(db, FAC_1, () =>
      db
        .query<{ h: { department_name: string; hod_name: string; hod_email: string; dean_name: string } }>(
          `SELECT get_staff_reporting_hierarchy(NULL) AS h`,
        )
        .then((r) => r.rows[0]!.h),
    );

    expect(hier.department_name).toBe('Computer Science & Engineering');
    expect(hier.hod_name).toBe('Dr. A. K. HOD');
    expect(hier.hod_email).toBe('hod1@sanjivani.edu.in');
    expect(hier.dean_name).toBe('Dr. R. K. Dean');

    // Outside email domain must fail validation
    await expect(
      as(db, FAC_1, () => db.query(`SELECT validate_staff_official_email('personal@gmail.com')`)),
    ).rejects.toThrow(/email_domain_mismatch/);

    // Valid institutional domain passes and records verified timestamp
    const emailRes = await as(db, FAC_1, () =>
      db
        .query<{ res: { valid: boolean; email: string } }>(
          `SELECT validate_staff_official_email('hariprasad@sanjivani.edu.in') AS res`,
        )
        .then((r) => r.rows[0]!.res),
    );
    expect(emailRes).toMatchObject({ valid: true, email: 'hariprasad@sanjivani.edu.in' });

    // Mobile verification OTP flow
    await expect(
      as(db, FAC_1, () => db.query(`SELECT request_staff_mobile_otp('12345')`)),
    ).rejects.toThrow(/invalid_phone/);

    const otpReq = await as(db, FAC_1, () =>
      db
        .query<{ r: { otp_id: string; phone: string; display_code: string } }>(
          `SELECT request_staff_mobile_otp('9876543210') AS r`,
        )
        .then((r) => r.rows[0]!.r),
    );
    expect(otpReq.phone).toBe('+91 9876543210');
    expect(otpReq.display_code).toMatch(/^\d{6}$/);

    // Wrong OTP rejected
    await expect(
      as(db, FAC_1, () => db.query(`SELECT verify_staff_mobile_otp($1, '000000')`, [otpReq.otp_id])),
    ).rejects.toThrow(/invalid_otp/);

    // Correct OTP verifies mobile
    const verified = await as(db, FAC_1, () =>
      db
        .query<{ r: { verified: boolean; phone: string } }>(
          `SELECT verify_staff_mobile_otp($1, $2) AS r`,
          [otpReq.otp_id, otpReq.display_code],
        )
        .then((r) => r.rows[0]!.r),
    );
    expect(verified).toMatchObject({ verified: true, phone: '+91 9876543210' });
  });

  it('stores joining date & dynamic timetable and blocks students from staff verification RPCs', async () => {
    const db = await freshDb();
    await seedHierarchy(db);

    await expect(
      as(db, STU_1, () => db.query(`SELECT validate_staff_official_email('stu1@sanjivani.edu.in')`)),
    ).rejects.toThrow(/forbidden/);

    await expect(
      as(db, STU_1, () => db.query(`SELECT request_staff_mobile_otp('9876543210')`)),
    ).rejects.toThrow(/forbidden/);

    await as(db, FAC_1, () =>
      db.query(
        `INSERT INTO staff_profiles (user_id, institution_id, full_name, joining_date, period_count, timetable_periods, timetable_entries)
         VALUES ($1, $2, 'Dr. Hariprasad', '2021-07-15', 4, $3::jsonb, $4::jsonb)
         ON CONFLICT (user_id) DO UPDATE SET joining_date = EXCLUDED.joining_date, period_count = EXCLUDED.period_count`,
        [
          FAC_1,
          INST_ID,
          JSON.stringify([{ periodNo: 1, label: 'Period 1', startTime: '09:00', endTime: '09:55' }]),
          JSON.stringify({ 'Mon:1': { subject: 'CSL-101', roomOrBatch: 'Lab 2', kind: 'lab' } }),
        ],
      ),
    );

    const stored = await as(db, FAC_1, () =>
      db.query<{ joining_date: string; period_count: number }>(
        `SELECT joining_date::text, period_count FROM staff_profiles WHERE user_id = $1`,
        [FAC_1],
      ),
    );
    expect(stored.rows[0]).toMatchObject({ joining_date: '2021-07-15', period_count: 4 });
  });
});
