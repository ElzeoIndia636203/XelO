import { describe, expect, it } from 'vitest';
import { as, freshDb } from './harness';

const INST_1 = '10000000-0000-0000-0000-000000000001';
const INST_2 = '10000000-0000-0000-0000-000000000002';
const SCHOOL_1 = '20000000-0000-0000-0000-000000000001';
const DEPT_1 = '30000000-0000-0000-0000-000000000001';
const SCHOOL_2 = '20000000-0000-0000-0000-000000000002';
const DEPT_2 = '30000000-0000-0000-0000-000000000002';

const SUPER_ADMIN = '00000000-0000-0000-0000-000000000001';
const HOD_1 = '00000000-0000-0000-0000-000000000002';
const HOD_2 = '00000000-0000-0000-0000-000000000003';
const FAC_1 = '00000000-0000-0000-0000-000000000010';
const FAC_2 = '00000000-0000-0000-0000-000000000011';
const STU_1 = '00000000-0000-0000-0000-000000000020';

const COURSE_1 = '40000000-0000-0000-0000-000000000001';
const BATCH_1 = '50000000-0000-0000-0000-000000000001';
const SESS_1 = '60000000-0000-0000-0000-000000000001';
const RUN_1 = '70000000-0000-0000-0000-000000000001';

describe('Phase 3 function, view, and table exposure lockdown', () => {
  it('scopes live_lab_stats, protects effective_roles/has_role, restricts dept_question_titles, and locks down anon', async () => {
    const db = await freshDb();

    await db.exec(`
      INSERT INTO institutions (id, name, email_domain, plan, plan_start, plan_end)
      VALUES
        ('${INST_1}', 'Inst One', 'inst1.edu.in', 'pro', CURRENT_DATE, (CURRENT_DATE + 30)::date),
        ('${INST_2}', 'Inst Two', 'inst2.edu.in', 'pro', CURRENT_DATE, (CURRENT_DATE + 30)::date)
      ON CONFLICT (id) DO NOTHING;

      INSERT INTO schools (id, institution_id, name) VALUES
        ('${SCHOOL_1}', '${INST_1}', 'School 1'),
        ('${SCHOOL_2}', '${INST_2}', 'School 2')
      ON CONFLICT (id) DO NOTHING;

      INSERT INTO departments (id, school_id, institution_id, code, name) VALUES
        ('${DEPT_1}', '${SCHOOL_1}', '${INST_1}', 'CSE1', 'CSE'),
        ('${DEPT_2}', '${SCHOOL_2}', '${INST_2}', 'CSE2', 'CSE')
      ON CONFLICT (id) DO NOTHING;

      INSERT INTO invites (email, institution_id, role, full_name, school_id, department_id, roll_no) VALUES
        ('admin@elzeo.in', NULL, 'super_admin', 'Super Admin', NULL, NULL, NULL),
        ('hod1@inst1.edu.in', '${INST_1}', 'hod', 'HOD 1', '${SCHOOL_1}', '${DEPT_1}', NULL),
        ('hod2@inst2.edu.in', '${INST_2}', 'hod', 'HOD 2', '${SCHOOL_2}', '${DEPT_2}', NULL),
        ('fac1@inst1.edu.in', '${INST_1}', 'faculty', 'Fac 1', '${SCHOOL_1}', '${DEPT_1}', NULL),
        ('fac2@inst1.edu.in', '${INST_1}', 'faculty', 'Fac 2', '${SCHOOL_1}', '${DEPT_1}', NULL),
        ('stu1@inst1.edu.in', '${INST_1}', 'student', 'Stu 1', '${SCHOOL_1}', '${DEPT_1}', '101');

      INSERT INTO auth.users (id, email) VALUES
        ('${SUPER_ADMIN}', 'admin@elzeo.in'),
        ('${HOD_1}', 'hod1@inst1.edu.in'),
        ('${HOD_2}', 'hod2@inst2.edu.in'),
        ('${FAC_1}', 'fac1@inst1.edu.in'),
        ('${FAC_2}', 'fac2@inst1.edu.in'),
        ('${STU_1}', 'stu1@inst1.edu.in');

      INSERT INTO courses (id, institution_id, department_id, faculty_id, code, title, ltpc, programme, semester, academic_year, section)
      VALUES ('${COURSE_1}', '${INST_1}', '${DEPT_1}', '${FAC_1}', 'CS101', 'Prog', '0-0-4-2', 'B.Tech', 'III', '2026-27', 'A');

      INSERT INTO batches (id, institution_id, course_id, name, class_code)
      VALUES ('${BATCH_1}', '${INST_1}', '${COURSE_1}', 'Batch A', 'EXP101');

      INSERT INTO sessions (id, institution_id, course_id, n, topic, status)
      VALUES ('${SESS_1}', '${INST_1}', '${COURSE_1}', 1, 'Loops', 'active');

      INSERT INTO session_runs (id, institution_id, session_id, batch_id)
      VALUES ('${RUN_1}', '${INST_1}', '${SESS_1}', '${BATCH_1}');
    `);

    // 1. live_lab_stats scoping
    await expect(
      as(db, null, () => db.query(`SELECT * FROM public.live_lab_stats(ARRAY['${COURSE_1}']::uuid[])`)),
    ).rejects.toThrow(/permission denied/i);

    await expect(
      as(db, STU_1, () => db.query(`SELECT * FROM public.live_lab_stats(ARRAY['${COURSE_1}']::uuid[])`)),
    ).rejects.toThrow(/forbidden/i);

    const unrel = await as(db, FAC_2, () =>
      db.query(`SELECT * FROM public.live_lab_stats(ARRAY['${COURSE_1}']::uuid[])`),
    );
    expect(unrel.rows).toHaveLength(0);

    const otherInst = await as(db, HOD_2, () =>
      db.query(`SELECT * FROM public.live_lab_stats(ARRAY['${COURSE_1}']::uuid[])`),
    );
    expect(otherInst.rows).toHaveLength(0);

    const ownFac = await as(db, FAC_1, () =>
      db.query(`SELECT * FROM public.live_lab_stats(ARRAY['${COURSE_1}']::uuid[])`),
    );
    expect(ownFac.rows).toHaveLength(1);

    const ownHod = await as(db, HOD_1, () =>
      db.query(`SELECT * FROM public.live_lab_stats(ARRAY['${COURSE_1}']::uuid[])`),
    );
    expect(ownHod.rows).toHaveLength(1);

    // 2. effective_roles & has_role cannot read other users unless super_admin
    const ownRoles = await as(db, STU_1, () =>
      db.query<{ r: string[] }>(`SELECT public.effective_roles('${STU_1}'::uuid) AS r`),
    );
    expect(ownRoles.rows[0]?.r).toContain('student');

    const snoopedRoles = await as(db, STU_1, () =>
      db.query<{ r: string[] }>(`SELECT public.effective_roles('${HOD_1}'::uuid)::text[] AS r`),
    );
    expect(snoopedRoles.rows[0]?.r).toEqual([]);

    const snoopedHasRole = await as(db, STU_1, () =>
      db.query<{ h: boolean }>(`SELECT public.has_role('hod'::user_role, '${HOD_1}'::uuid) AS h`),
    );
    expect(snoopedHasRole.rows[0]?.h).toBe(false);

    const adminRead = await as(db, SUPER_ADMIN, () =>
      db.query<{ h: boolean }>(`SELECT public.has_role('hod'::user_role, '${HOD_1}'::uuid) AS h`),
    );
    expect(adminRead.rows[0]?.h).toBe(true);

    // 3. dept_question_titles unreadable by anon & authenticated
    await expect(
      as(db, null, () => db.query(`SELECT * FROM public.dept_question_titles`)),
    ).rejects.toThrow(/permission denied/i);

    await expect(
      as(db, FAC_1, () => db.query(`SELECT * FROM public.dept_question_titles`)),
    ).rejects.toThrow(/permission denied/i);

    const svcView = await db.query(`SELECT * FROM public.dept_question_titles`);
    expect(svcView.rows).toEqual([]);

    // 4. anon cannot execute non-allowlisted functions or access any public tables/views
    await expect(
      as(db, null, () => db.query(`SELECT public.me()`)),
    ).rejects.toThrow(/permission denied/i);

    await expect(
      as(db, null, () => db.query(`SELECT * FROM public.courses`)),
    ).rejects.toThrow(/permission denied/i);

    const anonFuncs = await db.query<{ sig: string }>(`
      SELECT p.oid::regprocedure::text AS sig
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.prokind IN ('f', 'p')
        AND has_function_privilege('anon', p.oid, 'EXECUTE')
      ORDER BY 1
    `);
    expect(anonFuncs.rows.map((r) => r.sig)).toEqual([]);
  });
});
