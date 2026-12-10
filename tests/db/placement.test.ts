import type { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { as, freshDb } from './harness';

const INST_ID = '10000000-0000-0000-0000-000000000001';
const SCHOOL_ID = '20000000-0000-0000-0000-000000000001';
const DEPT_CSE = '30000000-0000-0000-0000-000000000001';

const SUPER_1 = '00000000-0000-0000-0000-000000000001';
const FAC_1 = '00000000-0000-0000-0000-000000000010';
const STU_1 = '00000000-0000-0000-0000-000000000020';
const STU_2 = '00000000-0000-0000-0000-000000000021';

async function setupUsers(db: PGlite) {
  await db.exec(`
    INSERT INTO institutions (id, name, email_domain, plan, plan_start, plan_end)
    VALUES ('${INST_ID}', 'Sanjivani University', 'sanjivani.edu.in', 'pro', CURRENT_DATE, (CURRENT_DATE + interval '30 days')::date);
    INSERT INTO schools (id, institution_id, name) VALUES ('${SCHOOL_ID}', '${INST_ID}', 'SET');
    INSERT INTO departments (id, institution_id, school_id, code, name) VALUES ('${DEPT_CSE}', '${INST_ID}', '${SCHOOL_ID}', 'CSE', 'CSE');

    INSERT INTO invites (email, institution_id, role, full_name, school_id, department_id, roll_no) VALUES
      ('admin@elzeo.in', NULL, 'super_admin', 'Elzeo Admin', NULL, NULL, NULL),
      ('fac1@sanjivani.edu.in', '${INST_ID}', 'faculty', 'Faculty One', '${SCHOOL_ID}', '${DEPT_CSE}', NULL),
      ('stu1@sanjivani.edu.in', '${INST_ID}', 'student', 'Student One', '${SCHOOL_ID}', '${DEPT_CSE}', '2301001'),
      ('stu2@sanjivani.edu.in', '${INST_ID}', 'student', 'Student Two', '${SCHOOL_ID}', '${DEPT_CSE}', '2301002');

    INSERT INTO auth.users (id, email) VALUES
      ('${SUPER_1}', 'admin@elzeo.in'),
      ('${FAC_1}', 'fac1@sanjivani.edu.in'),
      ('${STU_1}', 'stu1@sanjivani.edu.in'),
      ('${STU_2}', 'stu2@sanjivani.edu.in');
  `);
}

describe('0127_placement_portal', () => {
  it('allows student to upsert own CV profile and isolates it from other students', async () => {
    const db = await freshDb();
    await setupUsers(db);

    await as(db, STU_1, () =>
      db.query(
        `SELECT upsert_student_cv_profile(
          p_headline := 'Backend Engineer',
          p_branch := 'CSE',
          p_cgpa := '8.9',
          p_skills := ARRAY['Python', 'PostgreSQL']
        )`,
      ),
    );

    const ownRows = await as(db, STU_1, () =>
      db.query<{ headline: string; skills: string[] }>(`SELECT headline, skills FROM student_cv_profiles`),
    );
    expect(ownRows.rows).toHaveLength(1);
    expect(ownRows.rows[0]!.headline).toBe('Backend Engineer');

    // Student 2 cannot see Student 1's CV profile
    const otherRows = await as(db, STU_2, () =>
      db.query(`SELECT * FROM student_cv_profiles`),
    );
    expect(otherRows.rows).toHaveLength(0);

    // Faculty cannot call student CV upsert
    await expect(
      as(db, FAC_1, () =>
        db.query(`SELECT upsert_student_cv_profile(p_headline := 'Nope')`),
      ),
    ).rejects.toThrow(/forbidden/);
  });

  it('allows student to apply/withdraw jobs and blocks cross-student access', async () => {
    const db = await freshDb();
    await setupUsers(db);

    const jobRes = await db.query<{ id: string }>(
      `INSERT INTO placement_jobs (external_id, source, title, company, required_skills, apply_url)
       VALUES ('job-1', 'remotive', 'Junior Python Dev', 'Acme', ARRAY['Python', 'Docker'], 'https://example.com')
       RETURNING id`,
    );
    const jobId = jobRes.rows[0]!.id;

    const appId = await as(db, STU_1, () =>
      db
        .query<{ id: string }>(
          `SELECT apply_to_job($1, '{"headline":"Dev"}'::jsonb, 50, ARRAY['Python'], ARRAY['Docker'], '') AS id`,
          [jobId],
        )
        .then((r) => r.rows[0]!.id),
    );

    // Student 2 cannot see or withdraw Student 1's application
    const stu2Apps = await as(db, STU_2, () =>
      db.query(`SELECT * FROM job_applications`),
    );
    expect(stu2Apps.rows).toHaveLength(0);

    await expect(
      as(db, STU_2, () => db.query(`SELECT withdraw_job_application($1)`, [appId])),
    ).rejects.toThrow(/forbidden/);

    // Student 1 can withdraw
    await as(db, STU_1, () => db.query(`SELECT withdraw_job_application($1)`, [appId]));
    const after = await as(db, STU_1, () =>
      db.query<{ status: string }>(`SELECT status FROM job_applications WHERE id = $1`, [appId]),
    );
    expect(after.rows[0]!.status).toBe('withdrawn');
  });

  it('seeds FLYY4 industry certifications and restricts edits to super_admin', async () => {
    const db = await freshDb();
    await setupUsers(db);

    const certs = await as(db, STU_1, () =>
      db.query(`SELECT provider, title, flyy4_url FROM industry_certifications`),
    );
    expect(certs.rows.length).toBeGreaterThanOrEqual(10);

    await expect(
      as(db, STU_1, () =>
        db.query(
          `SELECT upsert_industry_certification(p_provider := 'Test', p_title := 'Test Cert')`,
        ),
      ),
    ).rejects.toThrow(/forbidden/);

    const newId = await as(db, SUPER_1, () =>
      db
        .query<{ id: string }>(
          `SELECT upsert_industry_certification(
            p_provider := 'FLYY4',
            p_title := 'Full-Stack Lab Track',
            p_track := 'Full-Stack Web',
            p_skills := ARRAY['React', 'Node.js']
          ) AS id`,
        )
        .then((r) => r.rows[0]!.id),
    );
    expect(newId).toBeTruthy();
  });
});
