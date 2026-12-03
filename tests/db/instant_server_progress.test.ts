import { describe, expect, it } from 'vitest';
import { as, freshDb } from './harness';

const INST = '10000000-0000-0000-0000-000000000001';
const SCHOOL = '20000000-0000-0000-0000-000000000001';
const DEPT = '30000000-0000-0000-0000-000000000001';
const FAC = '00000000-0000-0000-0000-000000000010';
const STU_1 = '00000000-0000-0000-0000-000000000020';
const STU_2 = '00000000-0000-0000-0000-000000000021';
const COURSE = '40000000-0000-0000-0000-000000000001';
const BATCH = '50000000-0000-0000-0000-000000000001';
const TEST_ID = '60000000-0000-0000-0000-000000000001';
const ATT_ID = '70000000-0000-0000-0000-000000000001';

describe('Phase 1 server-owned instant test progress & deadlines', () => {
  it('enforces idempotent locking, no skipping, lazy expiry, locked drafts, concurrency, and score preservation', async () => {
    const db = await freshDb();

    await db.exec(`
      INSERT INTO institutions (id, name, email_domain, plan, plan_start, plan_end)
      VALUES ('${INST}', 'Inst', 'inst.edu.in', 'pro', CURRENT_DATE, (CURRENT_DATE + 30)::date)
      ON CONFLICT (id) DO NOTHING;
      INSERT INTO schools (id, institution_id, name) VALUES ('${SCHOOL}', '${INST}', 'S1');
      INSERT INTO departments (id, school_id, institution_id, code, name) VALUES ('${DEPT}', '${SCHOOL}', '${INST}', 'CSE', 'CSE');
      INSERT INTO invites (email, institution_id, role, full_name, school_id, department_id, roll_no) VALUES
        ('fac@inst.edu.in', '${INST}', 'faculty', 'Fac', '${SCHOOL}', '${DEPT}', NULL),
        ('stu1@inst.edu.in', '${INST}', 'student', 'Stu 1', '${SCHOOL}', '${DEPT}', '101'),
        ('stu2@inst.edu.in', '${INST}', 'student', 'Stu 2', '${SCHOOL}', '${DEPT}', '102');
      INSERT INTO auth.users (id, email) VALUES
        ('${FAC}', 'fac@inst.edu.in'),
        ('${STU_1}', 'stu1@inst.edu.in'),
        ('${STU_2}', 'stu2@inst.edu.in');
      INSERT INTO courses (id, institution_id, department_id, faculty_id, code, title, ltpc, programme, semester, academic_year, section)
      VALUES ('${COURSE}', '${INST}', '${DEPT}', '${FAC}', 'CS101', 'Prog', '0-0-4-2', 'B.Tech', 'III', '2026-27', 'A');
      INSERT INTO batches (id, institution_id, course_id, name, class_code)
      VALUES ('${BATCH}', '${INST}', '${COURSE}', 'Batch A', 'INS101');
      INSERT INTO enrollments (institution_id, course_id, batch_id, student_id)
      VALUES ('${INST}', '${COURSE}', '${BATCH}', '${STU_1}');
    `);

    // 1. Duration validation: 60s * question_count <= total_duration_minutes * 60
    await expect(
      db.query(`
        INSERT INTO instant_tests (institution_id, course_id, created_by, test_code, topic, total_marks, question_count, difficulty, total_duration_minutes)
        VALUES ('${INST}', '${COURSE}', '${FAC}', 'BAD1', 'T', 20, 3, 'easy', 2)
      `),
    ).rejects.toThrow(/duration_too_short_for_questions/i);

    await db.exec(`
      INSERT INTO instant_tests (
        id, institution_id, course_id, created_by, test_code, topic, total_marks, question_count,
        difficulty, same_duration_per_q, total_duration_minutes, pretest_marks, viva_marks,
        questions, status, active
      )
      VALUES (
        '${TEST_ID}', '${INST}', '${COURSE}', '${FAC}', 'OK1', 'Arrays', 30, 3,
        'easy', true, 6, 5, 5,
        '[{"id":"q1","title":"Q1"},{"id":"q2","title":"Q2"},{"id":"q3","title":"Q3"}]'::jsonb,
        'active', true
      );

      INSERT INTO instant_test_attempts (
        id, institution_id, test_id, student_id, prn, student_name,
        assigned_question_ids, pretest_score, viva_score, started_at
      )
      VALUES (
        '${ATT_ID}', '${INST}', '${TEST_ID}', '${STU_1}', '101', 'Stu 1',
        ARRAY['q1', 'q2', 'q3'], 4, 3, now() - interval '10 seconds'
      );
    `);

    // 2. student_get_instant_attempt returns server_now, progress, pretest_draft, proctor_config
    const initPayload = await as(db, STU_1, () =>
      db.query<{ res: { server_now: string; progress: { current_idx: number; locked_idx: number[] }; proctor_config: { level: number } } }>(
        `SELECT public.student_get_instant_attempt('${ATT_ID}') AS res`,
      ),
    );
    expect(initPayload.rows[0]?.res.server_now).toBeTruthy();
    expect(initPayload.rows[0]?.res.progress.current_idx).toBe(0);
    expect(initPayload.rows[0]?.res.proctor_config.level).toBe(2);

    // 3. Cannot skip ahead (lock idx 1 while current_idx is 0)
    await expect(
      as(db, STU_1, () => db.query(`SELECT public.student_lock_instant_question('${ATT_ID}', 1, 'manual')`)),
    ).rejects.toThrow(/cannot_skip_question/i);

    // 4. Cannot lock another student's attempt
    await expect(
      as(db, STU_2, () => db.query(`SELECT public.student_lock_instant_question('${ATT_ID}', 0, 'manual')`)),
    ).rejects.toThrow(/forbidden/i);

    // 5. Concurrent lock calls on idx 0 produce one consistent result & idempotent repeat returns same progress
    const [l1, l2] = await Promise.all([
      as(db, STU_1, () =>
        db.query<{ p: { current_idx: number; locked_idx: number[] } }>(
          `SELECT public.student_lock_instant_question('${ATT_ID}', 0, 'manual') AS p`,
        ),
      ),
      as(db, STU_1, () =>
        db.query<{ p: { current_idx: number; locked_idx: number[] } }>(
          `SELECT public.student_lock_instant_question('${ATT_ID}', 0, 'manual') AS p`,
        ),
      ),
    ]);
    expect(l1.rows[0]?.p.current_idx).toBe(1);
    expect(l1.rows[0]?.p.locked_idx).toEqual([0]);
    expect(l2.rows[0]?.p.current_idx).toBe(1);
    expect(l2.rows[0]?.p.locked_idx).toEqual([0]);

    // 6. Draft rejected for locked question (after 5s grace) without throwing
    await db.exec(`
      UPDATE public.instant_test_attempts
      SET question_started_at = jsonb_set(question_started_at, '{1}', to_jsonb(now() - interval '10 seconds'), true)
      WHERE id = '${ATT_ID}';
    `);
    const lockedDraft = await as(db, STU_1, () =>
      db.query<{ r: { saved: boolean; reason: string } }>(
        `SELECT public.student_save_instant_draft('${ATT_ID}', 'q1', 'python', 'print(1)') AS r`,
      ),
    );
    expect(lockedDraft.rows[0]?.r.saved).toBe(false);
    expect(lockedDraft.rows[0]?.r.reason).toBe('question_locked');

    // 7. record_instant_submission preserves pretest_score (4) and viva_score (3)
    const scored = await db.query<{ r: { coding_score: number; final_score: number } }>(
      `SELECT public.record_instant_submission('${ATT_ID}', 'q2', '{"marks_awarded": 8}'::jsonb) AS r`,
    );
    expect(scored.rows[0]?.r.coding_score).toBe(8);
    expect(scored.rows[0]?.r.final_score).toBe(15);

    // 8. Lazy expiry advances multiple expired questions and submits at the end
    await db.exec(`
      UPDATE public.instant_test_attempts
      SET started_at = now() - interval '10 minutes',
          question_started_at = jsonb_build_object('0', now() - interval '10 minutes', '1', now() - interval '8 minutes')
      WHERE id = '${ATT_ID}';
    `);
    await db.query(`SELECT public.advance_expired_instant_questions('${ATT_ID}')`);
    const afterExp = await db.query<{ submitted_at: string | null; locked_idx: number[] }>(
      `SELECT submitted_at, locked_idx FROM public.instant_test_attempts WHERE id = '${ATT_ID}'`,
    );
    expect(afterExp.rows[0]?.submitted_at).not.toBeNull();
    expect(afterExp.rows[0]?.locked_idx).toEqual([0, 1, 2]);

    // Student cannot SELECT directly from instant_tests (RLS blocks direct reads; proctor_config comes from RPC)
    const directTestRead = await as(db, STU_1, () =>
      db.query(`SELECT id, proctor_config FROM public.instant_tests WHERE id = $1`, [TEST_ID]),
    );
    expect(directTestRead.rows).toEqual([]);

    // Pretest draft save: owner can save, other student gets forbidden, post-submit gets already_submitted
    const preAttId = '00000000-0000-4000-8000-00000000a002';
    await db.query(
      `INSERT INTO public.instant_test_attempts (
         id, institution_id, test_id, student_id, prn, student_name, started_at, pretest_answers, answers, total_score, final_score
       )
       SELECT $1, institution_id, $2, $3, '102', 'Student Two', now(), '{}'::jsonb, '{}'::jsonb, 0, 0
       FROM public.instant_tests WHERE id = $2`,
      [preAttId, TEST_ID, STU_2],
    );

    await as(db, STU_2, () =>
      db.query(`SELECT student_save_instant_pretest_draft($1, '{"pq1": 1}'::jsonb)`, [preAttId]),
    );
    const savedRow = await db.query<{ pretest_draft: Record<string, number> }>(
      `SELECT pretest_draft FROM public.instant_test_attempts WHERE id = $1`,
      [preAttId],
    );
    expect(savedRow.rows[0]?.pretest_draft).toEqual({ pq1: 1 });

    await expect(
      as(db, STU_1, () =>
        db.query(`SELECT student_save_instant_pretest_draft($1, '{"pq1": 0}'::jsonb)`, [preAttId]),
      ),
    ).rejects.toThrow(/forbidden/);

    await db.query(
      `UPDATE public.instant_test_attempts SET pretest_answers = '{"pq1": 1}'::jsonb WHERE id = $1`,
      [preAttId],
    );
    await expect(
      as(db, STU_2, () =>
        db.query(`SELECT student_save_instant_pretest_draft($1, '{"pq1": 2}'::jsonb)`, [preAttId]),
      ),
    ).rejects.toThrow(/already_submitted/);
  });
});
