import type { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { as, freshDb } from './harness';

const INST_1 = '10000000-0000-0000-0000-000000000001';
const INST_2 = '10000000-0000-0000-0000-000000000002';
const SCHOOL_1 = '20000000-0000-0000-0000-000000000001';
const DEPT_1 = '30000000-0000-0000-0000-000000000001';

const FAC_1 = '00000000-0000-0000-0000-000000000010';
const HOD_1 = '00000000-0000-0000-0000-000000000011';
const STU_1 = '00000000-0000-0000-0000-000000000020';
const FAC_2 = '00000000-0000-0000-0000-000000000030';

async function setupUsers(db: PGlite) {
  await db.exec(`
    INSERT INTO institutions (id, name, email_domain, plan, plan_start, plan_end) VALUES
      ('${INST_1}', 'Sanjivani University', 'sanjivani.edu.in', 'pro', CURRENT_DATE, (CURRENT_DATE + interval '30 days')::date),
      ('${INST_2}', 'Other University', 'other.edu.in', 'pro', CURRENT_DATE, (CURRENT_DATE + interval '30 days')::date);
    INSERT INTO schools (id, institution_id, name) VALUES ('${SCHOOL_1}', '${INST_1}', 'SET');
    INSERT INTO departments (id, institution_id, school_id, code, name) VALUES ('${DEPT_1}', '${INST_1}', '${SCHOOL_1}', 'CSE', 'CSE');

    INSERT INTO invites (email, institution_id, role, full_name, school_id, department_id, roll_no) VALUES
      ('fac1@sanjivani.edu.in', '${INST_1}', 'faculty', 'Faculty One', '${SCHOOL_1}', '${DEPT_1}', NULL),
      ('hod1@sanjivani.edu.in', '${INST_1}', 'hod', 'HOD One', '${SCHOOL_1}', '${DEPT_1}', NULL),
      ('stu1@sanjivani.edu.in', '${INST_1}', 'student', 'Student One', '${SCHOOL_1}', '${DEPT_1}', '2301001'),
      ('fac2@other.edu.in', '${INST_2}', 'faculty', 'Faculty Two', NULL, NULL, NULL);

    INSERT INTO auth.users (id, email) VALUES
      ('${FAC_1}', 'fac1@sanjivani.edu.in'),
      ('${HOD_1}', 'hod1@sanjivani.edu.in'),
      ('${STU_1}', 'stu1@sanjivani.edu.in'),
      ('${FAC_2}', 'fac2@other.edu.in');
  `);
}

describe('0138_staff_profiles', () => {
  it('allows faculty and HOD to upsert their own staff profile, blocks cross-user writes and student writes, and isolates across institutions', async () => {
    const db = await freshDb();
    await setupUsers(db);

    await as(db, FAC_1, () =>
      db.query(
        `INSERT INTO staff_profiles (user_id, institution_id, designation, headline, specializations)
         VALUES ($1, $2, 'Assistant Professor', 'Systems & Compilers', ARRAY['C', 'OS'])`,
        [FAC_1, INST_1],
      ),
    );

    await as(db, HOD_1, () =>
      db.query(
        `INSERT INTO staff_profiles (user_id, institution_id, designation, headline)
         VALUES ($1, $2, 'Professor & Head of Department', 'AI & Networks')`,
        [HOD_1, INST_1],
      ),
    );

    // Same institution can read
    const sameInst = await as(db, STU_1, () =>
      db.query<{ user_id: string }>('SELECT user_id FROM staff_profiles ORDER BY user_id'),
    );
    expect(sameInst.rows).toHaveLength(2);

    // Other institution cannot read
    const otherInst = await as(db, FAC_2, () =>
      db.query<{ user_id: string }>('SELECT user_id FROM staff_profiles'),
    );
    expect(otherInst.rows).toHaveLength(0);

    // Student cannot insert own staff profile
    await expect(
      as(db, STU_1, () =>
        db.query(
          `INSERT INTO staff_profiles (user_id, institution_id, designation)
           VALUES ($1, $2, 'Fake Faculty')`,
          [STU_1, INST_1],
        ),
      ),
    ).rejects.toThrow();

    // Faculty cannot overwrite HOD's staff profile (0 rows updated)
    const crossUpdate = await as(db, FAC_1, () =>
      db.query(
        `UPDATE staff_profiles SET designation = 'Hacked' WHERE user_id = $1 RETURNING user_id`,
        [HOD_1],
      ),
    );
    expect(crossUpdate.rows).toHaveLength(0);
  });
});
