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
const FAC_TEACH = '00000000-0000-0000-0000-000000000010';
const FAC_UNRELATED = '00000000-0000-0000-0000-000000000011';
const STU_1 = '00000000-0000-0000-0000-000000000020';
const STU_2 = '00000000-0000-0000-0000-000000000021';

const COURSE_1 = '40000000-0000-0000-0000-000000000001';
const BATCH_1 = '50000000-0000-0000-0000-000000000001';
const INSTANT_1 = '60000000-0000-0000-0000-000000000001';
const ATTEMPT_1 = '70000000-0000-0000-0000-000000000001';

describe('Phase 2 proctor storage scoping, MIME, and quota policies', () => {
  it('scopes reads by institution/course and enforces active attempt, MIME, and 200-object cap on upload', async () => {
    const db = await freshDb();

    // Stand up minimal storage schema + policies mirroring 0095
    await db.exec(`
      CREATE OR REPLACE FUNCTION storage.foldername(name text)
      RETURNS text[]
      LANGUAGE sql
      IMMUTABLE
      AS $$
        SELECT string_to_array(coalesce(name, ''), '/');
      $$;

      CREATE TABLE IF NOT EXISTS storage.objects (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        bucket_id text NOT NULL,
        name text NOT NULL,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
      GRANT USAGE ON SCHEMA storage TO authenticated, service_role;
      GRANT SELECT, INSERT ON storage.objects TO authenticated, service_role;

      CREATE POLICY proctor_staff_select ON storage.objects
        FOR SELECT TO authenticated
        USING (
          bucket_id = 'proctor'
          AND public.can_read_proctor_object(name)
        );

      CREATE POLICY proctor_student_insert ON storage.objects
        FOR INSERT TO authenticated
        WITH CHECK (
          bucket_id = 'proctor'
          AND public.can_upload_proctor_object(name)
          AND lower(coalesce(metadata->>'mimetype', '')) IN ('image/jpeg', 'image/png', 'image/webp')
        );
    `);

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
        ('fac1@inst1.edu.in', '${INST_1}', 'faculty', 'Fac Teach', '${SCHOOL_1}', '${DEPT_1}', NULL),
        ('fac2@inst1.edu.in', '${INST_1}', 'faculty', 'Fac Unrelated', '${SCHOOL_1}', '${DEPT_1}', NULL),
        ('stu1@inst1.edu.in', '${INST_1}', 'student', 'Student 1', '${SCHOOL_1}', '${DEPT_1}', '101'),
        ('stu2@inst1.edu.in', '${INST_1}', 'student', 'Student 2', '${SCHOOL_1}', '${DEPT_1}', '102');

      INSERT INTO auth.users (id, email) VALUES
        ('${SUPER_ADMIN}', 'admin@elzeo.in'),
        ('${HOD_1}', 'hod1@inst1.edu.in'),
        ('${HOD_2}', 'hod2@inst2.edu.in'),
        ('${FAC_TEACH}', 'fac1@inst1.edu.in'),
        ('${FAC_UNRELATED}', 'fac2@inst1.edu.in'),
        ('${STU_1}', 'stu1@inst1.edu.in'),
        ('${STU_2}', 'stu2@inst1.edu.in')
      ON CONFLICT (id) DO NOTHING;

      INSERT INTO courses (id, institution_id, department_id, faculty_id, code, title, ltpc, programme, semester, academic_year, section)
      VALUES ('${COURSE_1}', '${INST_1}', '${DEPT_1}', '${FAC_TEACH}', 'CS101', 'Prog', '0-0-4-2', 'B.Tech', 'III', '2026-27', 'A');

      INSERT INTO batches (id, institution_id, course_id, name, class_code)
      VALUES ('${BATCH_1}', '${INST_1}', '${COURSE_1}', 'Batch A', 'PRC101');

      INSERT INTO enrollments (institution_id, course_id, batch_id, student_id)
      VALUES ('${INST_1}', '${COURSE_1}', '${BATCH_1}', '${STU_1}');

      INSERT INTO storage.objects (bucket_id, name, metadata)
      VALUES ('proctor', '${STU_1}/snap-1.jpg', '{"mimetype":"image/jpeg"}'::jsonb);
    `);

    // 1. Cross-institution HOD denied (read and list)
    const hod2List = await as(db, HOD_2, () =>
      db.query<{ name: string }>(`SELECT name FROM storage.objects WHERE bucket_id = 'proctor'`),
    );
    expect(hod2List.rows).toHaveLength(0);

    // 2. Same-institution unrelated faculty denied
    const facUnrelList = await as(db, FAC_UNRELATED, () =>
      db.query<{ name: string }>(`SELECT name FROM storage.objects WHERE bucket_id = 'proctor'`),
    );
    expect(facUnrelList.rows).toHaveLength(0);

    // 3. Course faculty allowed
    const facTeachList = await as(db, FAC_TEACH, () =>
      db.query<{ name: string }>(`SELECT name FROM storage.objects WHERE bucket_id = 'proctor'`),
    );
    expect(facTeachList.rows).toHaveLength(1);

    // 4. Same-institution HOD & super_admin allowed
    const hod1List = await as(db, HOD_1, () =>
      db.query<{ name: string }>(`SELECT name FROM storage.objects WHERE bucket_id = 'proctor'`),
    );
    expect(hod1List.rows).toHaveLength(1);

    const saList = await as(db, SUPER_ADMIN, () =>
      db.query<{ name: string }>(`SELECT name FROM storage.objects WHERE bucket_id = 'proctor'`),
    );
    expect(saList.rows).toHaveLength(1);

    // 5. Other student cannot read STU_1's object
    const stu2List = await as(db, STU_2, () =>
      db.query<{ name: string }>(`SELECT name FROM storage.objects WHERE bucket_id = 'proctor'`),
    );
    expect(stu2List.rows).toHaveLength(0);

    // 6. Upload denied without an active proctored attempt
    await expect(
      as(db, STU_1, () =>
        db.query(
          `INSERT INTO storage.objects (bucket_id, name, metadata) VALUES ('proctor', '${STU_1}/snap-2.jpg', '{"mimetype":"image/jpeg"}'::jsonb)`,
        ),
      ),
    ).rejects.toThrow(/row-level security/i);

    // Create an active proctored instant test attempt for STU_1
    await db.exec(`
      INSERT INTO instant_tests (id, institution_id, course_id, created_by, test_code, topic, total_marks, question_count, difficulty, proctor_level)
      VALUES ('${INSTANT_1}', '${INST_1}', '${COURSE_1}', '${FAC_TEACH}', 'T1', 'Arrays', 20, 1, 'easy', 2);

      INSERT INTO instant_test_attempts (id, institution_id, test_id, student_id, prn, student_name)
      VALUES ('${ATTEMPT_1}', '${INST_1}', '${INSTANT_1}', '${STU_1}', '101', 'Student 1');
    `);

    // 7. Invalid MIME denied
    await expect(
      as(db, STU_1, () =>
        db.query(
          `INSERT INTO storage.objects (bucket_id, name, metadata) VALUES ('proctor', '${STU_1}/evil.pdf', '{"mimetype":"application/pdf"}'::jsonb)`,
        ),
      ),
    ).rejects.toThrow(/row-level security/i);

    // 8. Valid upload allowed
    await as(db, STU_1, () =>
      db.query(
        `INSERT INTO storage.objects (bucket_id, name, metadata) VALUES ('proctor', '${STU_1}/snap-2.jpg', '{"mimetype":"image/jpeg"}'::jsonb)`,
      ),
    );

    // 9. Over-quota (>= 200 objects) denied
    await db.exec(`
      INSERT INTO storage.objects (bucket_id, name, metadata)
      SELECT 'proctor', '${STU_1}/fill-' || g || '.jpg', '{"mimetype":"image/jpeg"}'::jsonb
      FROM generate_series(3, 200) AS g;
    `);
    await expect(
      as(db, STU_1, () =>
        db.query(
          `INSERT INTO storage.objects (bucket_id, name, metadata) VALUES ('proctor', '${STU_1}/snap-201.jpg', '{"mimetype":"image/jpeg"}'::jsonb)`,
        ),
      ),
    ).rejects.toThrow(/row-level security/i);
  });
});
