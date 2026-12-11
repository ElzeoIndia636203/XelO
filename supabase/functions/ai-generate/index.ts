import { z } from 'npm:zod@3.24.2';
import {
  tokenSimilarity,
  validateAnnouncementDraft,
  validateBankDraft,
  validateClassTaskDraft,
  validateCoursePlanReviewDraft,
  validateCourseSyllabusDraft,
  validateFeedbackLoopDraft,
  validateInstantBucketDraft,
  validateLabCandidatesDraft,
  validateOutcomesDraft,
  validateReportNarrativeDraft,
  validateSingleBank,
} from '../_shared/ai-schema.ts';
import { adminClient, userClient } from '../_shared/clients.ts';
import { json, readJsonBody, withHandler } from '../_shared/http.ts';
import type { AllowedLang } from '../_shared/judge.ts';
import { resolveLanguageIds, runOnJudge0 } from '../_shared/judge0.ts';
import { callLlmJson } from '../_shared/llm.ts';
import { checkRateLimit } from '../_shared/rate-limit.ts';
import { validateQuestionWithRunner } from '../_shared/validate.ts';

const BodySchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('outcomes'),
    course_id: z.string().uuid(),
    syllabus: z.string().min(20).max(50_000),
  }),
  z.object({
    kind: z.literal('course_syllabus'),
    course_id: z.string().uuid(),
    course_title: z.string().min(2).max(240),
    num_cos: z.number().int().min(2).max(8),
    student_level: z.enum(['ug_basic', 'ug_advanced', 'pg_advanced']),
    focus_notes: z.string().max(2000).optional(),
    po_list: z.string().max(4000).optional(),
  }),
  z.object({
    kind: z.literal('lab_candidates'),
    course_id: z.string().uuid(),
    session_id: z.string().uuid(),
  }),
  z.object({
    kind: z.literal('bank'),
    course_id: z.string().uuid(),
    session_id: z.string().uuid(),
    part: z.enum(['pre', 'post']).optional(),
    pre_sample: z.string().max(2000).optional(),
  }),
  z.object({
    kind: z.literal('class_task'),
    course_id: z.string().uuid(),
    week: z.number().int().min(1).max(30),
    task_type: z.enum(['quiz', 'fill', 'predict', 'debug', 'assignment', 'poll']),
    topic: z.string().min(2).max(200),
  }),
  z.object({
    kind: z.literal('announcement'),
    course_id: z.string().uuid(),
    topic: z.string().min(2).max(200),
    context: z.string().max(1000).optional(),
  }),
  z.object({
    kind: z.literal('report_narrative'),
    course_id: z.string().uuid(),
    metrics: z.record(z.unknown()),
  }),
  z.object({
    kind: z.literal('endsem_set'),
    course_id: z.string().uuid(),
    assessment_id: z.string().uuid(),
  }),
  z.object({
    kind: z.literal('feedback_loop'),
    course_id: z.string().uuid(),
    co_code: z.string().min(1).max(20),
    co_statement: z.string().max(1000).optional(),
  }),
  z.object({
    kind: z.literal('instant_test_bucket'),
    course_id: z.string().uuid(),
    topic: z.string().min(2).max(200),
    slot: z.number().int().min(1).max(20),
    bucket_size: z.number().int().min(1).max(15).default(15),
    difficulty: z.enum(['easy', 'medium', 'hard', 'mixed']),
    co_code: z.string().max(20).optional(),
    visible_count: z.number().int().min(1).max(10),
    hidden_count: z.number().int().min(1).max(10),
    allowed_langs: z.array(z.string()).max(6).optional(),
    avoid_titles: z.array(z.string()).max(60).optional(),
  }),
  z.object({
    kind: z.literal('course_plan_review'),
    course_id: z.string().uuid(),
  }),
  z.object({
    kind: z.literal('engagement_quiz'),
    course_id: z.string().uuid(),
    topic: z.string().min(2).max(200),
    difficulty: z.enum(['easy', 'medium', 'hard']),
    count: z.number().int().min(1).max(25),
    timer_seconds: z.number().int().min(10).max(120).default(20),
  }),
  z.object({
    kind: z.literal('ai_plag_check'),
    course_id: z.string().uuid(),
    assignment_id: z.string().uuid(),
    submission_id: z.string().uuid(),
  }),
  z.object({
    kind: z.literal('assignment_questions'),
    course_id: z.string().uuid(),
    title: z.string().min(2).max(200),
    difficulty: z.enum(['easy', 'medium', 'hard']),
    task_kind: z.enum(['assignment', 'class_test']).default('assignment'),
    graded: z.boolean().default(true),
    count: z.number().int().min(1).max(12).default(4),
  }),
  z.object({
    kind: z.literal('repair_lab_question'),
    course_id: z.string().uuid(),
    question_id: z.string().uuid(),
  }),
  z.object({
    kind: z.literal('resolve_bank_overlaps'),
    course_id: z.string().uuid(),
    session_id: z.string().uuid(),
    bank: z.enum(['pre', 'post']).default('post'),
  }),
]);

Deno.serve(withHandler(async (req: Request, { origin }) => {
  const parsedBody = await readJsonBody<unknown>(req, 256 * 1024);
  if (!parsedBody.ok) {
    return parsedBody.res;
  }

  const authHeader = req.headers.get('authorization');
  if (!authHeader) {
    return json({ error: 'forbidden' }, 401, origin);
  }

  const parsed = BodySchema.safeParse(parsedBody.data);
  if (!parsed.success) {
    return json({ error: 'invalid_input' }, 400, origin);
  }

  const uClient = userClient(authHeader);
  const { data: authData, error: authErr } = await uClient.auth.getUser();
  if (authErr || !authData.user) {
    return json({ error: 'forbidden' }, 401, origin);
  }

  const admin = adminClient();
  const rate = await checkRateLimit(admin, {
    endpoint: 'ai-generate',
    req,
    userId: authData.user.id,
    windowSeconds: 60,
    max: 10,
    failClosed: false,
  });
  if (!rate.allowed) {
    return json({ error: 'rate_limited' }, 429, origin);
  }

  const { data: course } = await admin
    .from('courses')
    .select('id, code, title, faculty_id, institution_id, department_id, allowed_langs, rubric, approval_hod_ids')
    .eq('id', parsed.data.course_id)
    .single();

  if (!course) {
    return json({ error: 'forbidden' }, 403, origin);
  }

  let authorized = course.faculty_id === authData.user.id;
  if (!authorized && (parsed.data.kind === 'feedback_loop' || parsed.data.kind === 'course_plan_review')) {
    const { data: callerProf } = await admin
      .from('profiles')
      .select('role, roles, institution_id, department_id, hod_department_id, active')
      .eq('id', authData.user.id)
      .single();
    if (callerProf && callerProf.active) {
      const rolesList = Array.isArray(callerProf.roles) ? callerProf.roles : [callerProf.role];
      const hodDept = (callerProf as { hod_department_id?: string | null }).hod_department_id ?? callerProf.department_id;
      const approvalHods = Array.isArray((course as { approval_hod_ids?: string[] }).approval_hod_ids)
        ? ((course as { approval_hod_ids?: string[] }).approval_hod_ids ?? [])
        : [];
      authorized =
        rolesList.includes('super_admin') ||
        (callerProf.institution_id === course.institution_id &&
          (rolesList.includes('dean') ||
            rolesList.includes('coe') ||
            rolesList.includes('vc') ||
            (rolesList.includes('hod') &&
              (hodDept === course.department_id || approvalHods.includes(authData.user.id)))));
    }
  }

  if (!authorized) {
    return json({ error: 'forbidden' }, 403, origin);
  }

  const { data: runId, error: creditErr } = await uClient.rpc('consume_ai_credit', {
    p_feature: parsed.data.kind,
    p_course_id: parsed.data.course_id,
  });

  if (creditErr || !runId) {
    const code = creditErr?.message ?? 'insufficient_credits';
    return json({ error: code }, 400, origin);
  }

  try {
    if (parsed.data.kind === 'outcomes') {
      const draft = await callLlmJson(
        {
          task: 'academic',
          system:
            'You are XeIO Assist, an NBA/NAAC outcome-based education expert. Return ONLY valid JSON with shape {"outcomes":[{"code":"CO1","statement":"...","btl":3,"unit":1}],"map":[{"co":"CO1","po":"PO1","level":3}]}. Rules: (1) Carefully analyze each CO statement, its Bloom level (BTL 1..6), and the exact PO/PSO definitions provided. (2) Map ONLY to the PO/PSO codes provided (or PO1..PO11, PSO1..PSO2 if none listed). (3) Evaluate EVERY PO and EVERY PSO (including PSO1, PSO2, etc.) for each CO: assign strength 1 (low), 2 (moderate), 3 (high), or omit/0 only if genuinely unrelated. Core technical/programming COs should map to relevant PSOs as well as PO1/PO2/PO3/PO5. Do NOT map non-technical POs (ethics, environment, society, communication, project management) unless the CO explicitly covers them. (4) Recheck the entire matrix before finalizing: COs with similar technical scope and the same BTL level must have consistent, balanced mapping strengths.',
          user: `Course: ${course.code} ${course.title}\n\n${parsed.data.syllabus}`,
        },
        validateOutcomesDraft,
      );

      await admin.from('ai_runs').update({ status: 'completed' }).eq('id', runId);
      await admin.rpc('audit', {
        p_action: 'ai_generate_outcomes',
        p_object_type: 'course',
        p_object_id: course.id,
        p_detail: { run_id: runId, outcomes: draft.outcomes.length },
        p_institution_id: course.institution_id,
        p_actor_id: authData.user.id,
      });
      return json({ draft, run_id: runId }, 200, origin);
    }

    if (parsed.data.kind === 'course_syllabus') {
      const levelGuidance =
        parsed.data.student_level === 'ug_basic'
          ? 'UG level - Basic: keep topics simple, clear, and foundational with gradual progression and practical basics.'
          : parsed.data.student_level === 'ug_advanced'
            ? 'UG level - Advanced: keep moderate overall rigor and include at most 2-3 difficult/advanced topics across the syllabus.'
            : 'PG level - Advanced: design an advanced graduate-level syllabus assuming UG level concepts as a prerequisite.';

      const draft = await callLlmJson(
        {
          task: 'academic',
          system:
            'You are XeIO Assist, an NBA/NAAC curriculum and outcome-based education expert. Return ONLY valid JSON with shape {"syllabus_title":"...","level_summary":"...","units":[{"unit":1,"co":"CO1","title":"...","topics":["...","..."],"hours":4}],"outcomes":[{"code":"CO1","statement":"...","btl":3,"unit":1}],"map":[{"co":"CO1","po":"PO1","level":3}]}. Rules: (1) Generate the exact requested number of COs (CO1..CON) and matching syllabus units. (2) Strictly follow the student level difficulty guidance. (3) Assign realistic Bloom Taxonomy levels (btl 1..6) appropriate for the student level. (4) Map ONLY to the PO/PSO codes provided (or PO1..PO11, PSO1..PSO2 if none listed), with strengths 1 (low), 2 (moderate), 3 (high), omitting unrelated mappings.',
          user:
            `Course: ${course.code} — ${parsed.data.course_title}\n` +
            `Number of COs & Units: ${parsed.data.num_cos}\n` +
            `Student level: ${levelGuidance}\n` +
            (parsed.data.focus_notes?.trim() ? `Focus / prerequisite notes: ${parsed.data.focus_notes.trim()}\n` : '') +
            (parsed.data.po_list?.trim() ? `\nRegistered Department POs and PSOs:\n${parsed.data.po_list.trim()}` : ''),
        },
        validateCourseSyllabusDraft,
      );

      await admin.from('ai_runs').update({ status: 'completed' }).eq('id', runId);
      await admin.rpc('audit', {
        p_action: 'ai_generate_course_syllabus',
        p_object_type: 'course',
        p_object_id: course.id,
        p_detail: {
          run_id: runId,
          student_level: parsed.data.student_level,
          outcomes: draft.outcomes.length,
          units: draft.units.length,
        },
        p_institution_id: course.institution_id,
        p_actor_id: authData.user.id,
      });
      return json({ draft, run_id: runId }, 200, origin);
    }

    if (parsed.data.kind === 'class_task') {
      const draft = await callLlmJson(
        {
          task: 'classroom',
          system:
            'You are XeIO Assist. Return ONLY valid JSON {"title":"...","body":"...","payload":{"code":"...","options":["..."]},"answer_key":{"expected":"...","accept":["..."]}}. Draft one concise in-class task matching the requested type (quiz needs 4 options & 0-based index string expected; poll needs 3-4 options; fill/predict/debug include C code snippet & expected answer; assignment states input/output specs).',
          user: `Course: ${course.code} ${course.title}\nWeek: ${parsed.data.week}\nTask type: ${parsed.data.task_type}\nTopic: ${parsed.data.topic}`,
        },
        validateClassTaskDraft,
      );

      await admin.from('ai_runs').update({ status: 'completed' }).eq('id', runId);
      await admin.rpc('audit', {
        p_action: 'ai_generate_class_task',
        p_object_type: 'course',
        p_object_id: course.id,
        p_detail: { run_id: runId, week: parsed.data.week, task_type: parsed.data.task_type },
        p_institution_id: course.institution_id,
        p_actor_id: authData.user.id,
      });
      return json({ draft, run_id: runId }, 200, origin);
    }

    if (parsed.data.kind === 'course_syllabus') {
      const levelGuidance =
        parsed.data.student_level === 'ug_basic'
          ? 'UG level - Basic: keep topics simple, clear, and foundational with gradual progression and practical basics.'
          : parsed.data.student_level === 'ug_advanced'
            ? 'UG level - Advanced: keep moderate overall rigor and include at most 2-3 difficult/advanced topics across the syllabus.'
            : 'PG level - Advanced: design an advanced graduate-level syllabus assuming UG level concepts as a prerequisite.';

      const draft = await callLlmJson(
        {
          task: 'academic',
          system:
            'You are XeIO Assist, an NBA/NAAC curriculum and outcome-based education expert. Return ONLY valid JSON with shape {"syllabus_title":"...","level_summary":"...","units":[{"unit":1,"co":"CO1","title":"...","topics":["...","..."],"hours":4}],"outcomes":[{"code":"CO1","statement":"...","btl":3,"unit":1}],"map":[{"co":"CO1","po":"PO1","level":3}]}. Rules: (1) Generate the exact requested number of COs (CO1..CON) and matching syllabus units. (2) Strictly follow the student level difficulty guidance. (3) Assign realistic Bloom Taxonomy levels (btl 1..6) appropriate for the student level. (4) Map ONLY to the PO/PSO codes provided (or PO1..PO11, PSO1..PSO2 if none listed), with strengths 1 (low), 2 (moderate), 3 (high), omitting unrelated mappings.',
          user:
            `Course: ${course.code} — ${parsed.data.course_title}\n` +
            `Number of COs & Units: ${parsed.data.num_cos}\n` +
            `Student level: ${levelGuidance}\n` +
            (parsed.data.focus_notes?.trim() ? `Focus / prerequisite notes: ${parsed.data.focus_notes.trim()}\n` : '') +
            (parsed.data.po_list?.trim() ? `\nRegistered Department POs and PSOs:\n${parsed.data.po_list.trim()}` : ''),
        },
        validateCourseSyllabusDraft,
      );

      await admin.from('ai_runs').update({ status: 'completed' }).eq('id', runId);
      await admin.rpc('audit', {
        p_action: 'ai_generate_course_syllabus',
        p_object_type: 'course',
        p_object_id: course.id,
        p_detail: {
          run_id: runId,
          student_level: parsed.data.student_level,
          outcomes: draft.outcomes.length,
          units: draft.units.length,
        },
        p_institution_id: course.institution_id,
        p_actor_id: authData.user.id,
      });
      return json({ draft, run_id: runId }, 200, origin);
    }

    if (parsed.data.kind === 'announcement') {
      const draft = await callLlmJson(
        {
          task: 'classroom',
          system:
            'You are XeIO Assist. Return ONLY valid JSON {"title":"...","body":"..."} with a short, plain classroom announcement for university programming lab students.',
          user: `Course: ${course.code} ${course.title}\nTopic: ${parsed.data.topic}\nContext: ${parsed.data.context ?? ''}`,
        },
        validateAnnouncementDraft,
      );

      await admin.from('ai_runs').update({ status: 'completed' }).eq('id', runId);
      await admin.rpc('audit', {
        p_action: 'ai_generate_announcement',
        p_object_type: 'course',
        p_object_id: course.id,
        p_detail: { run_id: runId },
        p_institution_id: course.institution_id,
        p_actor_id: authData.user.id,
      });
      return json({ draft, run_id: runId }, 200, origin);
    }

    if (parsed.data.kind === 'course_syllabus') {
      const levelGuidance =
        parsed.data.student_level === 'ug_basic'
          ? 'UG level - Basic: keep topics simple, clear, and foundational with gradual progression and practical basics.'
          : parsed.data.student_level === 'ug_advanced'
            ? 'UG level - Advanced: keep moderate overall rigor and include at most 2-3 difficult/advanced topics across the syllabus.'
            : 'PG level - Advanced: design an advanced graduate-level syllabus assuming UG level concepts as a prerequisite.';

      const draft = await callLlmJson(
        {
          task: 'academic',
          system:
            'You are XeIO Assist, an NBA/NAAC curriculum and outcome-based education expert. Return ONLY valid JSON with shape {"syllabus_title":"...","level_summary":"...","units":[{"unit":1,"co":"CO1","title":"...","topics":["...","..."],"hours":4}],"outcomes":[{"code":"CO1","statement":"...","btl":3,"unit":1}],"map":[{"co":"CO1","po":"PO1","level":3}]}. Rules: (1) Generate the exact requested number of COs (CO1..CON) and matching syllabus units. (2) Strictly follow the student level difficulty guidance. (3) Assign realistic Bloom Taxonomy levels (btl 1..6) appropriate for the student level. (4) Map ONLY to the PO/PSO codes provided (or PO1..PO11, PSO1..PSO2 if none listed), with strengths 1 (low), 2 (moderate), 3 (high), omitting unrelated mappings.',
          user:
            `Course: ${course.code} — ${parsed.data.course_title}\n` +
            `Number of COs & Units: ${parsed.data.num_cos}\n` +
            `Student level: ${levelGuidance}\n` +
            (parsed.data.focus_notes?.trim() ? `Focus / prerequisite notes: ${parsed.data.focus_notes.trim()}\n` : '') +
            (parsed.data.po_list?.trim() ? `\nRegistered Department POs and PSOs:\n${parsed.data.po_list.trim()}` : ''),
        },
        validateCourseSyllabusDraft,
      );

      await admin.from('ai_runs').update({ status: 'completed' }).eq('id', runId);
      await admin.rpc('audit', {
        p_action: 'ai_generate_course_syllabus',
        p_object_type: 'course',
        p_object_id: course.id,
        p_detail: {
          run_id: runId,
          student_level: parsed.data.student_level,
          outcomes: draft.outcomes.length,
          units: draft.units.length,
        },
        p_institution_id: course.institution_id,
        p_actor_id: authData.user.id,
      });
      return json({ draft, run_id: runId }, 200, origin);
    }

    if (parsed.data.kind === 'report_narrative') {
      const draft = await callLlmJson(
        {
          task: 'academic',
          system:
            'You are XeIO Assist. Return ONLY valid JSON {"internal_summary":"...","overall_summary":"...","bos_suggestions":"..."}. Base every percentage or count strictly on the supplied metrics.',
          user: `Course: ${course.code} ${course.title}\nComputed metrics JSON:\n${JSON.stringify(parsed.data.metrics)}`,
        },
        validateReportNarrativeDraft,
      );

      await admin.from('ai_runs').update({ status: 'completed' }).eq('id', runId);
      await admin.rpc('audit', {
        p_action: 'ai_generate_report_narrative',
        p_object_type: 'course',
        p_object_id: course.id,
        p_detail: { run_id: runId },
        p_institution_id: course.institution_id,
        p_actor_id: authData.user.id,
      });
      return json({ draft, run_id: runId }, 200, origin);
    }

    if (parsed.data.kind === 'course_syllabus') {
      const levelGuidance =
        parsed.data.student_level === 'ug_basic'
          ? 'UG level - Basic: keep topics simple, clear, and foundational with gradual progression and practical basics.'
          : parsed.data.student_level === 'ug_advanced'
            ? 'UG level - Advanced: keep moderate overall rigor and include at most 2-3 difficult/advanced topics across the syllabus.'
            : 'PG level - Advanced: design an advanced graduate-level syllabus assuming UG level concepts as a prerequisite.';

      const draft = await callLlmJson(
        {
          task: 'academic',
          system:
            'You are XeIO Assist, an NBA/NAAC curriculum and outcome-based education expert. Return ONLY valid JSON with shape {"syllabus_title":"...","level_summary":"...","units":[{"unit":1,"co":"CO1","title":"...","topics":["...","..."],"hours":4}],"outcomes":[{"code":"CO1","statement":"...","btl":3,"unit":1}],"map":[{"co":"CO1","po":"PO1","level":3}]}. Rules: (1) Generate the exact requested number of COs (CO1..CON) and matching syllabus units. (2) Strictly follow the student level difficulty guidance. (3) Assign realistic Bloom Taxonomy levels (btl 1..6) appropriate for the student level. (4) Map ONLY to the PO/PSO codes provided (or PO1..PO11, PSO1..PSO2 if none listed), with strengths 1 (low), 2 (moderate), 3 (high), omitting unrelated mappings.',
          user:
            `Course: ${course.code} — ${parsed.data.course_title}\n` +
            `Number of COs & Units: ${parsed.data.num_cos}\n` +
            `Student level: ${levelGuidance}\n` +
            (parsed.data.focus_notes?.trim() ? `Focus / prerequisite notes: ${parsed.data.focus_notes.trim()}\n` : '') +
            (parsed.data.po_list?.trim() ? `\nRegistered Department POs and PSOs:\n${parsed.data.po_list.trim()}` : ''),
        },
        validateCourseSyllabusDraft,
      );

      await admin.from('ai_runs').update({ status: 'completed' }).eq('id', runId);
      await admin.rpc('audit', {
        p_action: 'ai_generate_course_syllabus',
        p_object_type: 'course',
        p_object_id: course.id,
        p_detail: {
          run_id: runId,
          student_level: parsed.data.student_level,
          outcomes: draft.outcomes.length,
          units: draft.units.length,
        },
        p_institution_id: course.institution_id,
        p_actor_id: authData.user.id,
      });
      return json({ draft, run_id: runId }, 200, origin);
    }

    if (parsed.data.kind === 'feedback_loop') {
      const questions = await callLlmJson(
        {
          task: 'classroom',
          system:
            'You are XeIO Assist. Return ONLY valid JSON {"questions":[{"id":"q_1","category":"engagement","prompt":"..."}]}. Draft exactly 15 concise 5-to-1 rating-scale statements (5=Excellent/Strongly Agree, 1=Needs Improvement/Strongly Disagree): first 5 with category="engagement" (classroom/lab engagement & participation), next 5 with category="support" (faculty support, resource sharing, and doubt clarification), and final 5 with category="co_specific" tailored to the specific Course Outcome.',
          user: `Course: ${course.code} ${course.title}\nCourse Outcome: ${parsed.data.co_code} — ${parsed.data.co_statement ?? ''}`,
        },
        validateFeedbackLoopDraft,
      );

      await admin.from('ai_runs').update({ status: 'completed' }).eq('id', runId);
      await admin.rpc('audit', {
        p_action: 'ai_generate_feedback_loop',
        p_object_type: 'course',
        p_object_id: course.id,
        p_detail: { run_id: runId, co_code: parsed.data.co_code },
        p_institution_id: course.institution_id,
        p_actor_id: authData.user.id,
      });

      return json({ questions, run_id: runId }, 200, origin);
    }

    if (parsed.data.kind === 'instant_test_bucket') {
      const bucketSize = parsed.data.bucket_size ?? 15;
      const fallbackDiff =
        parsed.data.difficulty === 'mixed' ? 'medium' : parsed.data.difficulty;
      const avoid = (parsed.data.avoid_titles ?? []).slice(0, 40).join(' | ');
      const targetLangs = (parsed.data.allowed_langs && parsed.data.allowed_langs.length > 0
        ? parsed.data.allowed_langs
        : ((course.allowed_langs as string[] | null) ?? ['c'])
      ).slice(0, 6);
      const questions = await callLlmJson(
        {
          task: 'coding',
          system: `You are XeIO Assist. Return ONLY valid JSON {"questions":[...]}. Generate exactly ${bucketSize} distinct, well-defined programming problems for Question Slot ${parsed.data.slot}. Each problem MUST include: title, statement (clear problem definition), input_spec, output_spec, constraints, sample_input, sample_output, difficulty ("easy"|"medium"|"hard"), visible_tests (exact array of ${parsed.data.visible_count} {"input":"...","expected":"..."}), hidden_tests (exact array of ${parsed.data.hidden_count} {"input":"...","expected":"..."}), and references (object mapping each requested language code [${targetLangs.join(', ')}] to a complete working stdin/stdout reference solution that passes all visible and hidden tests). All test cases must use exact stdin/stdout.`,
          user: `Course: ${course.code} ${course.title}\nTopic: ${parsed.data.topic}\nDifficulty: ${parsed.data.difficulty}\nCO: ${parsed.data.co_code ?? 'CO1'}\nSlot: ${parsed.data.slot}\nLanguages: ${targetLangs.join(', ')}\nAvoid titles: ${avoid}`,
          maxTokens: 8192,
        },
        (raw) =>
          validateInstantBucketDraft(
            raw,
            bucketSize,
            parsed.data.visible_count,
            parsed.data.hidden_count,
            fallbackDiff,
          ),
      );
      await admin.from('ai_runs').update({ status: 'completed' }).eq('id', runId);
      await admin.rpc('audit', {
        p_action: 'ai_generate_instant_test_bucket',
        p_object_type: 'course',
        p_object_id: course.id,
        p_detail: { run_id: runId, slot: parsed.data.slot, count: questions.length },
        p_institution_id: course.institution_id,
        p_actor_id: authData.user.id,
      });
      return json({ questions, run_id: runId }, 200, origin);
    }

    if (parsed.data.kind === 'course_plan_review') {
      const [{ data: outcomes }, { data: coPoMap }] = await Promise.all([
        admin
          .from('course_outcomes')
          .select('id, code, statement, unit, btl')
          .eq('course_id', course.id)
          .order('code'),
        admin
          .from('co_po_map')
          .select('co_id, po_code, level')
          .eq('course_id', course.id),
      ]);

      const review = await callLlmJson(
        {
          task: 'academic',
          system:
            'You are XeIO Assist reviewing a programming lab course plan for an HOD (NBA/NAAC compliance). Return ONLY valid JSON {"verdict":"approve"|"revise","summary":"...","strengths":["..."],"gaps":["..."],"suggested_remark":"..."}. Be concise and specific: check CO clarity & Bloom level (BTL) progression, CO-PO/PSO mapping coverage, and the 50-mark rubric.',
          user: `Course: ${course.code} ${course.title}\nAllowed languages: ${JSON.stringify(course.allowed_langs)}\nRubric: ${JSON.stringify((course as { rubric?: unknown }).rubric)}\nOutcomes: ${JSON.stringify(outcomes ?? [])}\nCO-PO Map: ${JSON.stringify(coPoMap ?? [])}`,
          maxTokens: 1024,
        },
        validateCoursePlanReviewDraft,
      );

      await admin.from('ai_runs').update({ status: 'completed' }).eq('id', runId);
      await admin.rpc('audit', {
        p_action: 'ai_review_course_plan',
        p_object_type: 'course',
        p_object_id: course.id,
        p_detail: { run_id: runId, verdict: review.verdict },
        p_institution_id: course.institution_id,
        p_actor_id: authData.user.id,
      });
      return json({ review, run_id: runId }, 200, origin);
    }

    if (parsed.data.kind === 'engagement_quiz') {
      const targetCount = parsed.data.count;
      const defaultTimer = parsed.data.timer_seconds ?? 20;
      const questions = await callLlmJson(
        {
          task: 'academic',
          system: `You are XeIO Assist generating a timed live classroom quiz. Return ONLY valid JSON {"questions":[{"prompt":"...","options":["A","B","C","D"],"correct_index":0,"timer_seconds":${defaultTimer}}]}. Generate exactly ${targetCount} crisp, unambiguous MCQs with 4 options each and 0-based correct_index.`,
          user: `Course: ${course.code} ${course.title}\nTopic: ${parsed.data.topic}\nDifficulty: ${parsed.data.difficulty}\nCount: ${targetCount}\nTimer per question: ${defaultTimer}s`,
          maxTokens: 4096,
        },
        (raw) => {
          const obj = raw as { questions?: unknown[] };
          if (!obj || !Array.isArray(obj.questions) || obj.questions.length === 0) {
            throw new Error('invalid_quiz_questions');
          }
          return obj.questions.slice(0, targetCount).map((q) => {
            const item = q as {
              prompt?: string;
              options?: unknown[];
              correct_index?: number;
              timer_seconds?: number;
            };
            const opts = Array.isArray(item.options)
              ? item.options.map((o) => String(o)).slice(0, 4)
              : [];
            if (!item.prompt || opts.length < 2) {
              throw new Error('invalid_quiz_item');
            }
            const idx = Math.max(
              0,
              Math.min(opts.length - 1, Math.round(Number(item.correct_index ?? 0))),
            );
            return {
              prompt: String(item.prompt).trim(),
              options: opts,
              correct_index: idx,
              timer_seconds: Math.max(10, Math.min(120, Math.round(Number(item.timer_seconds ?? defaultTimer)))),
            };
          });
        },
      );

      await admin.from('ai_runs').update({ status: 'completed' }).eq('id', runId);
      return json({ questions, run_id: runId }, 200, origin);
    }

    if (parsed.data.kind === 'assignment_questions') {
      const targetCount = parsed.data.count;
      const isGraded = parsed.data.graded;
      const label = parsed.data.task_kind === 'class_test' ? 'Class Test' : 'Assignment';
      const questions = await callLlmJson(
        {
          task: 'academic',
          system: isGraded
            ? `You are XeIO Assist drafting ${label} problems for university students who will submit written/coding PDF answers. Return ONLY valid JSON {"questions":[{"prompt":"...","max_marks":5}]}. Generate exactly ${targetCount} clear, well-scoped questions matched to the requested difficulty with sensible integer max_marks.`
            : `You are XeIO Assist drafting ungraded practice ${label} problems. Return ONLY valid JSON {"questions":[{"prompt":"...","max_marks":0}]}. Generate exactly ${targetCount} clear questions with max_marks set to 0.`,
          user: `Course: ${course.code} ${course.title}\nType: ${label}\nTitle / Topic: ${parsed.data.title}\nDifficulty: ${parsed.data.difficulty}\nGraded: ${isGraded ? 'Yes' : 'No (set max_marks to 0)'}\nNumber of questions: ${targetCount}`,
          maxTokens: 3072,
        },
        (raw) => {
          const obj = raw as { questions?: unknown[] };
          if (!obj || !Array.isArray(obj.questions) || obj.questions.length === 0) {
            throw new Error('invalid_assignment_questions');
          }
          return obj.questions.slice(0, targetCount).map((q, idx) => {
            const item = q as { prompt?: unknown; max_marks?: unknown };
            const prompt = typeof item?.prompt === 'string' ? item.prompt.trim() : '';
            if (!prompt) {
              throw new Error('invalid_assignment_question_item');
            }
            const parsedMarks = Number(item?.max_marks ?? (isGraded ? 5 : 0));
            const maxMarks = isGraded
              ? Math.max(1, Math.min(100, Number.isFinite(parsedMarks) ? Math.round(parsedMarks) : 5))
              : 0;
            return {
              id: `q${idx + 1}`,
              prompt,
              max_marks: maxMarks,
            };
          });
        },
      );

      await admin.from('ai_runs').update({ status: 'completed' }).eq('id', runId);
      return json({ questions, run_id: runId }, 200, origin);
    }

    if (parsed.data.kind === 'ai_plag_check') {
      const { data: targetSub } = await admin
        .from('pdf_assignment_submissions')
        .select('id, assignment_id, course_id, student_id, file_name, extracted_text')
        .eq('id', parsed.data.submission_id)
        .eq('assignment_id', parsed.data.assignment_id)
        .eq('course_id', course.id)
        .single();

      if (!targetSub) {
        throw new Error('not_found');
      }

      const { data: peerSubs } = await admin
        .from('pdf_assignment_submissions')
        .select('id, student_id, file_name, extracted_text')
        .eq('assignment_id', parsed.data.assignment_id)
        .neq('id', targetSub.id);

      const shingles = (txt: string): Set<string> => {
        const words = txt
          .toLowerCase()
          .replace(/[^a-z0-9\s]/g, ' ')
          .split(/\s+/)
          .filter(Boolean);
        const set = new Set<string>();
        for (let i = 0; i <= words.length - 4; i++) {
          set.add(words.slice(i, i + 4).join(' '));
        }
        return set;
      };

      const targetText = String(targetSub.extracted_text ?? '').trim();
      const targetSet = shingles(targetText);
      let maxSim = 0;
      const matchedPeers: Array<{ submission_id: string; student_id: string; similarity: number }> = [];

      for (const peer of peerSubs ?? []) {
        const pSet = shingles(String(peer.extracted_text ?? ''));
        if (targetSet.size === 0 || pSet.size === 0) continue;
        let overlap = 0;
        for (const s of targetSet) {
          if (pSet.has(s)) overlap++;
        }
        const union = targetSet.size + pSet.size - overlap;
        const sim = union > 0 ? Math.round((overlap / union) * 100) : 0;
        if (sim > maxSim) maxSim = sim;
        if (sim >= 15) {
          matchedPeers.push({
            submission_id: String(peer.id),
            student_id: String(peer.student_id),
            similarity: sim,
          });
        }
      }

      let aiScore = 0;
      let aiSignals: string[] = [];
      let summary = 'Insufficient extracted text in PDF to run AI writing analysis.';

      if (targetText.length >= 40) {
        const aiAnalysis = await callLlmJson(
          {
            task: 'academic',
            system:
              'You are an academic integrity reviewer. Analyze the student submission excerpt and estimate the likelihood (0 to 100) that it was generated by an LLM/AI rather than written by a student. Return ONLY valid JSON {"ai_score":0,"signals":["..."],"summary":"..."}.',
            user: `File: ${targetSub.file_name}\n\nExcerpt:\n${targetText.slice(0, 6000)}`,
            maxTokens: 512,
          },
          (raw) => {
            const o = raw as { ai_score?: number; signals?: unknown[]; summary?: string };
            const score = Math.max(0, Math.min(100, Math.round(Number(o?.ai_score ?? 0))));
            return {
              ai_score: score,
              signals: Array.isArray(o?.signals) ? o.signals.map(String).slice(0, 5) : [],
              summary: typeof o?.summary === 'string' ? o.summary.slice(0, 400) : 'Analysis completed.',
            };
          },
        );
        aiScore = aiAnalysis.ai_score;
        aiSignals = aiAnalysis.signals;
        summary = aiAnalysis.summary;
      }

      const plagReport = {
        checked_at: new Date().toISOString(),
        text_length: targetText.length,
        matched_peers: matchedPeers.sort((a, b) => b.similarity - a.similarity).slice(0, 5),
        ai_signals: aiSignals,
        summary,
      };

      await admin
        .from('pdf_assignment_submissions')
        .update({
          ai_score: aiScore,
          plag_score: maxSim,
          plag_report: plagReport,
        })
        .eq('id', targetSub.id);

      await admin.from('ai_runs').update({ status: 'completed' }).eq('id', runId);
      return json({ ai_score: aiScore, plag_score: maxSim, plag_report: plagReport, run_id: runId }, 200, origin);
    }

    if (parsed.data.kind === 'repair_lab_question') {
      const { data: qRow } = await admin
        .from('questions')
        .select('id, course_id, session_id, title, statement, input_spec, output_spec, constraints, difficulty, co_code, valid, validation_note')
        .eq('id', parsed.data.question_id)
        .eq('course_id', course.id)
        .single();

      if (!qRow) {
        throw new Error('not_found');
      }

      const judgeUrl = Deno.env.get('JUDGE0_URL');
      if (!judgeUrl) {
        throw new Error('runner_not_configured');
      }

      const langIds = resolveLanguageIds(Deno.env.get('JUDGE0_LANG_IDS'));
      const judgeKey = Deno.env.get('JUDGE0_API_KEY') ?? undefined;
      const judgeHeader = Deno.env.get('JUDGE0_AUTH_HEADER') ?? 'X-Auth-Token';
      const allowedLangs = ((course.allowed_langs as AllowedLang[] | null) ?? ['c']);
      const primaryLang = allowedLangs[0] ?? 'c';

      const [{ data: tcRows }, { data: refRows }] = await Promise.all([
        admin
          .from('test_cases')
          .select('ord, input, expected, hidden')
          .eq('question_id', qRow.id)
          .order('ord'),
        admin
          .from('reference_solutions')
          .select('lang, code')
          .eq('question_id', qRow.id),
      ]);

      const vis = (tcRows ?? []).filter((t) => !t.hidden).map((t) => ({
        input: String(t.input ?? ''),
        expected: String(t.expected ?? ''),
      }));
      const hid = (tcRows ?? []).filter((t) => t.hidden).map((t) => ({
        input: String(t.input ?? ''),
        expected: String(t.expected ?? ''),
      }));
      const refsMap = new Map<AllowedLang, string>();
      for (const r of refRows ?? []) {
        const l = String(r.lang ?? '').toLowerCase() as AllowedLang;
        if (l) refsMap.set(l, String(r.code ?? ''));
      }
      const refsObj = Object.fromEntries(refsMap.entries()) as Partial<Record<AllowedLang, string>>;

      let currentCand = {
        title: String(qRow.title ?? 'Lab Question'),
        statement: String(qRow.statement ?? ''),
        input_spec: String(qRow.input_spec ?? ''),
        output_spec: String(qRow.output_spec ?? ''),
        constraints: String(qRow.constraints ?? ''),
        difficulty: (String(qRow.difficulty ?? 'medium') as 'easy' | 'medium' | 'hard'),
        co_code: String(qRow.co_code ?? 'CO1'),
        visible_tests: vis.length === 2 ? vis : [...vis, { input: '0', expected: '0' }, { input: '1', expected: '1' }].slice(0, 2),
        hidden_tests: hid.length === 3 ? hid : [...hid, { input: '2', expected: '2' }, { input: '3', expected: '3' }, { input: '4', expected: '4' }].slice(0, 3),
        references: refsObj as Record<string, string>,
      };

      const runCheck = async (cand: typeof currentCand) => {
        const refLangs = Object.entries(cand.references)
          .filter(([, code]) => Boolean(code?.trim()))
          .map(([lang]) => lang as AllowedLang);
        const testsSpec = [
          ...cand.visible_tests.map((tc, i) => ({ ord: i + 1, input: tc.input, expected: tc.expected, hidden: false })),
          ...cand.hidden_tests.map((tc, i) => ({ ord: i + 3, input: tc.input, expected: tc.expected, hidden: true })),
        ];
        return validateQuestionWithRunner({
          allowedLangs: refLangs.length > 0 ? refLangs : allowedLangs,
          tests: testsSpec,
          references: cand.references as Partial<Record<AllowedLang, string>>,
          delayBetweenCasesMs: 350,
          runTest: (lang, code, tc) =>
            runOnJudge0({ baseUrl: judgeUrl, apiKey: judgeKey, authHeader: judgeHeader, langIds }, lang, code, tc),
        });
      };

      let valRes = await runCheck(currentCand);
      if (!valRes.valid && valRes.failure_detail?.is_transient) {
        await new Promise((r) => setTimeout(r, 1500));
        valRes = await runCheck(currentCand);
      }

      if (valRes.valid || valRes.failure_detail?.is_transient) {
        await admin
          .from('questions')
          .update({ valid: valRes.valid, validation_note: valRes.validation_note })
          .eq('id', qRow.id);
        let sessionStatus: string | null = null;
        if (qRow.session_id) {
          const { data: refreshed } = await admin.rpc('refresh_session_status', { p_session_id: qRow.session_id });
          sessionStatus = (refreshed as string | null) ?? null;
        }
        await admin.rpc('refund_ai_credit', {
          p_run_id: runId,
          p_reason: valRes.valid ? 'passed_without_ai_repair' : 'transient_runner_limit',
        });
        return json({
          question_id: qRow.id,
          valid: valRes.valid,
          validation_note: valRes.validation_note,
          session_status: sessionStatus,
          repaired: false,
        }, 200, origin);
      }

      // Inspect code + test cases + actual Judge0 diff and correct up to 2 passes
      let didModify = false;
      for (let attempt = 0; attempt < 2 && !valRes.valid && !valRes.failure_detail?.is_transient; attempt += 1) {
        const failDetail = valRes.failure_detail
          ? JSON.stringify(valRes.failure_detail)
          : valRes.validation_note;
        const repairedList = await callLlmJson(
          {
            task: 'coding',
            system:
              'You are XeIO Assist debugging and fixing a programming lab question. Carefully reinspect the problem statement, all 2 visible + 3 hidden test cases, the reference code, and the exact execution failure. Fix logical bugs in the reference solution, fix wrong expected outputs in test cases, and clarify the statement/input/output specs if ambiguous. Return ONLY valid JSON {"candidates":[...]} with 1 fixed candidate preserving exact keys: title, statement, input_spec, output_spec, constraints, difficulty, co_code, visible_tests (2 items), hidden_tests (3 items), references.',
            user: `Failure note: ${valRes.validation_note}\nExact failing case detail: ${failDetail}\nPrimary language: ${primaryLang}\nTarget CO: ${currentCand.co_code}\nExisting question JSON:\n${JSON.stringify(currentCand)}`,
            maxTokens: 3000,
          },
          (raw) => validateLabCandidatesDraft(raw, [primaryLang], [], 1),
        );
        if (repairedList[0]) {
          currentCand = {
            ...currentCand,
            ...repairedList[0],
            co_code: currentCand.co_code,
            difficulty: currentCand.difficulty,
          };
          didModify = true;
          valRes = await runCheck(currentCand);
        }
      }

      if (didModify) {
        await admin
          .from('questions')
          .update({
            title: currentCand.title,
            statement: currentCand.statement,
            input_spec: currentCand.input_spec,
            output_spec: currentCand.output_spec,
            constraints: currentCand.constraints,
            valid: valRes.valid,
            validation_note: valRes.validation_note,
          })
          .eq('id', qRow.id);

        await admin.from('test_cases').delete().eq('question_id', qRow.id);
        await admin.from('test_cases').insert([
          ...currentCand.visible_tests.map((tc, i) => ({
            institution_id: course.institution_id,
            question_id: qRow.id,
            ord: i + 1,
            input: tc.input,
            expected: tc.expected,
            hidden: false,
            marks: 5,
          })),
          ...currentCand.hidden_tests.map((tc, i) => ({
            institution_id: course.institution_id,
            question_id: qRow.id,
            ord: i + 3,
            input: tc.input,
            expected: tc.expected,
            hidden: true,
            marks: 5,
          })),
        ]);

        await admin.from('reference_solutions').delete().eq('question_id', qRow.id);
        await admin.from('reference_solutions').insert(
          Object.entries(currentCand.references).map(([lang, code]) => ({
            institution_id: course.institution_id,
            question_id: qRow.id,
            lang,
            code,
          })),
        );
      } else {
        await admin
          .from('questions')
          .update({ valid: valRes.valid, validation_note: valRes.validation_note })
          .eq('id', qRow.id);
      }

      let sessionStatus: string | null = null;
      if (qRow.session_id) {
        const { data: refreshed } = await admin.rpc('refresh_session_status', { p_session_id: qRow.session_id });
        sessionStatus = (refreshed as string | null) ?? null;
      }

      await admin.from('ai_runs').update({ status: 'completed' }).eq('id', runId);
      await admin.rpc('audit', {
        p_action: 'ai_repair_lab_question',
        p_object_type: 'question',
        p_object_id: qRow.id,
        p_detail: { run_id: runId, valid: valRes.valid, repaired: didModify },
        p_institution_id: course.institution_id,
        p_actor_id: authData.user.id,
      });

      return json({
        question_id: qRow.id,
        valid: valRes.valid,
        validation_note: valRes.validation_note,
        session_status: sessionStatus,
        repaired: didModify,
      }, 200, origin);
    }

    const sessionId = parsed.data.session_id;
    const { data: session } = await admin
      .from('sessions')
      .select('id, course_id, n, topic, btl, co_id')
      .eq('id', sessionId)
      .single();

    if (!session || session.course_id !== course.id) {
      throw new Error('not_found');
    }

    const { data: coRow } = session.co_id
      ? await admin.from('course_outcomes').select('code, statement').eq('id', session.co_id).single()
      : { data: null };

    if (parsed.data.kind === 'resolve_bank_overlaps') {
      const requestedBank = parsed.data.bank;
      const { data: allBankRows, error: fetchBankErr } = await admin
        .from('bank_items')
        .select('id, bank, level, stem, options, answer, approved')
        .eq('session_id', session.id);

      if (fetchBankErr) {
        throw new Error('db_read_failed');
      }

      const preItems = (allBankRows ?? []).filter((r) => r.bank === 'pre');
      const postItems = (allBankRows ?? []).filter((r) => r.bank === 'post');

      // Prefer modifying the requested bank unless the requested bank is already approved and the other side is unapproved
      const requestedList = requestedBank === 'pre' ? preItems : postItems;
      const otherList = requestedBank === 'pre' ? postItems : preItems;
      const requestedAllApproved = requestedList.length > 0 && requestedList.every((r) => Boolean(r.approved));
      const otherAllApproved = otherList.length > 0 && otherList.every((r) => Boolean(r.approved));

      const targetBank: 'pre' | 'post' =
        requestedAllApproved && !otherAllApproved
          ? requestedBank === 'pre'
            ? 'post'
            : 'pre'
          : requestedBank;

      const targetRows = targetBank === 'pre' ? preItems : postItems;
      const peerRows = targetBank === 'pre' ? postItems : preItems;

      const colliding = targetRows.filter((row) =>
        peerRows.some((peer) => tokenSimilarity(String(row.stem ?? ''), String(peer.stem ?? '')) >= 0.8),
      );

      if (colliding.length === 0) {
        await admin.rpc('refund_ai_credit', {
          p_run_id: runId,
          p_reason: 'no_bank_overlaps_remaining',
        });
        return json({ replaced_count: 0, remaining_overlaps: 0, bank: targetBank }, 200, origin);
      }

      const avoidStems = [
        ...peerRows.map((r) => String(r.stem ?? '')),
        ...targetRows.filter((r) => !colliding.some((c) => c.id === r.id)).map((r) => String(r.stem ?? '')),
      ];

      let remainingQueue = [...colliding];
      let replacedCount = 0;

      for (let pass = 0; pass < 2 && remainingQueue.length > 0; pass += 1) {
        const neededSpec = remainingQueue.map((r, i) => ({
          slot: i + 1,
          level: String(r.level ?? 'easy'),
          old_stem: String(r.stem ?? ''),
        }));

        const generated = await callLlmJson(
          {
            task: 'bank',
            system:
              'You are XeIO Assist replacing overlapping MCQ bank questions. Return ONLY valid JSON {"items":[{"level":"easy|medium|hard","stem":"...","options":["A","B","C","D"],"answer":0}]}. Each replacement question MUST cover a different angle/concept within the same session topic so its wording and structure do NOT overlap with ANY existing question in either bank. Keep exact count and levels.',
            user: `Course: ${course.code} ${course.title}\nSession S${session.n}: ${session.topic}\nCO: ${coRow?.code ?? 'CO1'} (${coRow?.statement ?? ''}), BTL L${session.btl}\nBank being updated: ${targetBank}-test\nReplace these ${neededSpec.length} item(s) matching each level cleanly:\n${JSON.stringify(neededSpec)}\n\nStrictly avoid matching or paraphrasing any of these existing stems:\n${avoidStems.slice(0, 90).join(' | ')}`,
            maxTokens: 3500,
          },
          (raw) => {
            const obj = raw as { items?: unknown[] };
            if (!obj || !Array.isArray(obj.items) || obj.items.length === 0) {
              throw new Error('invalid_ai_shape');
            }
            return obj.items.map((entry) => {
              const e = entry as { level?: unknown; stem?: unknown; options?: unknown[]; answer?: unknown };
              const stem = typeof e?.stem === 'string' ? e.stem.trim() : '';
              const options = Array.isArray(e?.options) ? e.options.map((o) => String(o).trim()).filter(Boolean).slice(0, 4) : [];
              const rawAns = Number(e?.answer);
              const ans = Number.isFinite(rawAns)
                ? Math.max(0, Math.min(Math.max(0, options.length - 1), Math.round(rawAns)))
                : 0;
              const lvl = e?.level === 'hard' || e?.level === 'medium' || e?.level === 'easy' ? e.level : 'easy';
              return { level: lvl, stem, options, answer: ans };
            });
          },
        );

        const nextRemaining: typeof remainingQueue = [];
        const pool = [...generated];

        for (const orig of remainingQueue) {
          const origLevel = String(orig.level ?? 'easy');
          const matchIdx = pool.findIndex(
            (cand) =>
              cand.stem.length >= 6 &&
              cand.options.length >= 2 &&
              cand.level === origLevel &&
              !avoidStems.some((s) => tokenSimilarity(cand.stem, s) >= 0.72),
          );
          const fallbackIdx =
            matchIdx >= 0
              ? matchIdx
              : pool.findIndex(
                  (cand) =>
                    cand.stem.length >= 6 &&
                    cand.options.length >= 2 &&
                    !avoidStems.some((s) => tokenSimilarity(cand.stem, s) >= 0.72),
                );

          if (fallbackIdx < 0) {
            nextRemaining.push(orig);
            continue;
          }

          const picked = pool.splice(fallbackIdx, 1)[0]!;
          const { error: updErr } = await admin
            .from('bank_items')
            .update({
              stem: picked.stem,
              options: picked.options,
              answer: picked.answer,
              approved: false,
            })
            .eq('id', orig.id);

          if (updErr) {
            nextRemaining.push(orig);
            continue;
          }

          avoidStems.push(picked.stem);
          replacedCount += 1;
        }

        remainingQueue = nextRemaining;
      }

      await admin.from('ai_runs').update({ status: 'completed' }).eq('id', runId);
      await admin.rpc('audit', {
        p_action: 'ai_resolve_bank_overlaps',
        p_object_type: 'session',
        p_object_id: session.id,
        p_detail: {
          run_id: runId,
          bank: targetBank,
          replaced_count: replacedCount,
          remaining_overlaps: remainingQueue.length,
        },
        p_institution_id: course.institution_id,
        p_actor_id: authData.user.id,
      });

      return json({
        replaced_count: replacedCount,
        remaining_overlaps: remainingQueue.length,
        bank: targetBank,
        run_id: runId,
      }, 200, origin);
    }

    if (parsed.data.kind === 'lab_candidates') {
      const { data: existingQs } = await admin
        .from('questions')
        .select('title')
        .eq('course_id', course.id);
      const existingTitles = (existingQs ?? []).map((q) => q.title as string);
      const allowedLangs = ((course.allowed_langs as AllowedLang[] | null) ?? ['c']);
      const primaryLang = allowedLangs[0] ?? 'c';

      const draftBatch = (difficulties: string) =>
        callLlmJson(
          {
            task: 'coding',
            system:
              'You are XeIO Assist. Return ONLY valid JSON {"candidates":[...]}. Generate exactly 2 distinct programming lab questions. Each candidate has: title, statement, input_spec, output_spec, constraints, difficulty, co_code, visible_tests (exact array of 2 {input, expected}), hidden_tests (exact array of 3 {input, expected}), and references (object mapping enabled language code to working stdin/stdout solution). Keep statements and code concise. Trace your reference code step-by-step on every test input so expected stdout matches 100% exactly.',
            user: `Course: ${course.code} ${course.title}\nSession S${session.n}: ${session.topic}\nCO: ${coRow?.code ?? 'CO1'} (${coRow?.statement ?? ''}), BTL L${session.btl}\nDifficulties: ${difficulties}\nEnabled language: ${primaryLang}\nAvoid these existing titles: ${existingTitles.slice(0, 40).join(' | ')}`,
            maxTokens: 3500,
          },
          (raw) => validateLabCandidatesDraft(raw, [primaryLang], existingTitles, 2),
        );

      const [batchA, batchB] = await Promise.all([
        draftBatch('easy, medium'),
        draftBatch('hard, medium'),
      ]);
      const candidates = [...batchA, ...batchB];

      const judgeUrl = Deno.env.get('JUDGE0_URL');
      const langIds = resolveLanguageIds(Deno.env.get('JUDGE0_LANG_IDS'));
      const judgeKey = Deno.env.get('JUDGE0_API_KEY') ?? undefined;
      const judgeHeader = Deno.env.get('JUDGE0_AUTH_HEADER') ?? 'X-Auth-Token';

      const insertedIds: string[] = [];
      const shouldInlineValidate = Boolean(judgeUrl);
      let lastFailureNote = '';

      // Validate each candidate ONE BY ONE and ONLY insert & proceed to the next once validation passes
      for (const rawCand of candidates) {
        let activeCand = rawCand;
        let isValid: boolean | null = null;
        let valNote = '';

        if (shouldInlineValidate && judgeUrl) {
          const runCandidateValidation = async (c: typeof rawCand) => {
            const refLangs = Object.keys(c.references) as AllowedLang[];
            const testsSpec = [
              ...c.visible_tests.map((tc, i) => ({
                ord: i + 1,
                input: tc.input,
                expected: tc.expected,
                hidden: false,
              })),
              ...c.hidden_tests.map((tc, i) => ({
                ord: i + 3,
                input: tc.input,
                expected: tc.expected,
                hidden: true,
              })),
            ];
            return validateQuestionWithRunner({
              allowedLangs: refLangs.length > 0 ? refLangs : allowedLangs,
              tests: testsSpec,
              references: c.references,
              delayBetweenCasesMs: 350,
              runTest: (lang, code, tc) =>
                runOnJudge0(
                  { baseUrl: judgeUrl, apiKey: judgeKey, authHeader: judgeHeader, langIds },
                  lang,
                  code,
                  tc,
                ),
            });
          };

          let valRes = await runCandidateValidation(activeCand);

          // Pause briefly and retry once on transient rate limit;
          // if test cases actually failed, inspect exact failure_detail and run up to 2 AI repair passes.
          if (!valRes.valid && valRes.failure_detail?.is_transient) {
            await new Promise((r) => setTimeout(r, 1500));
            valRes = await runCandidateValidation(activeCand);
          }

          for (let repairPass = 0; repairPass < 2 && !valRes.valid && !valRes.failure_detail?.is_transient; repairPass += 1) {
            try {
              const failInfo = valRes.failure_detail
                ? JSON.stringify(valRes.failure_detail)
                : valRes.validation_note;
              const repaired = await callLlmJson(
                {
                  task: 'coding',
                  system:
                    'You are XeIO Assist debugging a lab programming question. Reinspect the problem statement, all 2 visible + 3 hidden test cases, reference code, and exact Judge0 failure output. Correct the code and/or test case expected outputs so every single case passes 100%. Return ONLY valid JSON {"candidates":[...]} with 1 fixed candidate.',
                  user: `Failure: ${valRes.validation_note}\nExact failure detail: ${failInfo}\nPrimary language: ${primaryLang}\nQuestion JSON:\n${JSON.stringify(activeCand)}`,
                  maxTokens: 2800,
                },
                (raw) => validateLabCandidatesDraft(raw, [primaryLang], existingTitles, 1),
              );
              if (repaired[0]) {
                activeCand = repaired[0];
                valRes = await runCandidateValidation(activeCand);
              } else {
                break;
              }
            } catch {
              break;
            }
          }

          isValid = valRes.valid;
          valNote = valRes.validation_note;

          if (!valRes.valid) {
            lastFailureNote = valRes.validation_note;
            // Do not insert an unvalidated question or rush into the next one on validation failure
            continue;
          }
        }

        const { data: qRow, error: insErr } = await admin
          .from('questions')
          .insert({
            institution_id: course.institution_id,
            course_id: course.id,
            kind: 'lab',
            session_id: session.id,
            co_code: activeCand.co_code,
            difficulty: activeCand.difficulty,
            title: activeCand.title,
            statement: activeCand.statement,
            input_spec: activeCand.input_spec,
            output_spec: activeCand.output_spec,
            constraints: activeCand.constraints,
            status: 'candidate',
            source: 'ai',
            valid: isValid,
            validation_note: valNote || null,
            created_by: authData.user.id,
          })
          .select('id')
          .single();

        if (insErr || !qRow) {
          throw new Error('db_insert_failed');
        }

        const tcRows = [
          ...activeCand.visible_tests.map((tc, i) => ({
            institution_id: course.institution_id,
            question_id: qRow.id,
            ord: i + 1,
            input: tc.input,
            expected: tc.expected,
            hidden: false,
            marks: 5,
          })),
          ...activeCand.hidden_tests.map((tc, i) => ({
            institution_id: course.institution_id,
            question_id: qRow.id,
            ord: i + 3,
            input: tc.input,
            expected: tc.expected,
            hidden: true,
            marks: 5,
          })),
        ];
        await admin.from('test_cases').insert(tcRows);

        const refRows = Object.entries(activeCand.references).map(([lang, code]) => ({
          institution_id: course.institution_id,
          question_id: qRow.id,
          lang,
          code,
        }));
        await admin.from('reference_solutions').insert(refRows);

        existingTitles.push(activeCand.title);
        insertedIds.push(qRow.id as string);

        // Gentle pace before validating & creating the next candidate
        if (shouldInlineValidate) {
          await new Promise((r) => setTimeout(r, 350));
        }
      }

      if (shouldInlineValidate && insertedIds.length === 0) {
        throw new Error(lastFailureNote || 'validation_failed');
      }

      await admin.rpc('refresh_session_status', { p_session_id: session.id });
      await admin.from('ai_runs').update({ status: 'completed' }).eq('id', runId);
      await admin.rpc('audit', {
        p_action: 'ai_generate_lab_candidates',
        p_object_type: 'session',
        p_object_id: session.id,
        p_detail: { run_id: runId, count: insertedIds.length, validated_only: shouldInlineValidate },
        p_institution_id: course.institution_id,
        p_actor_id: authData.user.id,
      });

      return json(
        {
          question_ids: insertedIds,
          validated_count: insertedIds.length,
          run_id: runId,
        },
        200,
        origin,
      );
    }

    if (parsed.data.kind === 'endsem_set') {
      const { data: assess } = await admin
        .from('assessments')
        .select('id, course_id, rules, cos')
        .eq('id', parsed.data.assessment_id)
        .eq('course_id', course.id)
        .single();
      if (!assess) {
        await admin.rpc('refund_ai_credit', { p_run_id: runId, p_reason: 'assessment_not_found' });
        return json({ error: 'not_found' }, 404, origin);
      }

      const { data: existingTitles } = await admin
        .from('dept_question_titles')
        .select('normalized_title, title')
        .eq('department_id', course.department_id);
      const usedSet = new Set((existingTitles ?? []).map((r) => String(r.normalized_title)));
      const excludeList = (existingTitles ?? []).slice(0, 80).map((r) => String(r.title));

      const raw = await callLlmJson(
        {
          task: 'coding',
          system:
            'Generate 40 distinct programming exam questions as JSON {"candidates": [...]}. Each candidate has co_code, difficulty, title, statement, input_spec, output_spec, constraints, visible_tests (2), hidden_tests (3), references (map of lang->code), starter_code (map of lang->code). Do NOT reuse any title in exclude_titles.',
          user: JSON.stringify({
            course_code: course.code,
            course_title: course.title,
            allowed_langs: allowedLangs,
            rules: assess.rules,
            exclude_titles: excludeList,
          }),
        },
        (data) => {
          const obj = data as { candidates?: unknown[] };
          if (!Array.isArray(obj?.candidates) || obj.candidates.length === 0) {
            return { ok: false, error: 'missing_candidates' } as const;
          }
          // Validate first 4 as structural sample via existing lab candidate schema
          const sample = validateLabCandidatesDraft({ candidates: obj.candidates.slice(0, 4) }, allowedLangs);
          if (!sample.ok) return sample;
          return { ok: true, value: obj.candidates } as const;
        },
      );

      if (!raw.ok) {
        await admin.rpc('refund_ai_credit', { p_run_id: runId, p_reason: raw.error });
        return json({ error: 'ai_invalid_output' }, 502, origin);
      }

      const judgeUrl = Deno.env.get('JUDGE0_URL');
      const judgeKey = Deno.env.get('JUDGE0_API_KEY') ?? '';
      const judgeHeader = Deno.env.get('JUDGE0_AUTH_HEADER') ?? 'X-Auth-Token';
      const langIds = await resolveLanguageIds(judgeUrl ?? '', judgeKey, judgeHeader);
      const marksPerTest = Number((assess.rules as { marks_per_test?: number })?.marks_per_test ?? 5);

      const insertedIds: string[] = [];
      for (const item of raw.value.slice(0, 40)) {
        const cand = item as {
          co_code?: string;
          difficulty?: string;
          title?: string;
          statement?: string;
          input_spec?: string;
          output_spec?: string;
          constraints?: string;
          starter_code?: Record<string, string>;
          visible_tests?: { input: string; expected: string }[];
          hidden_tests?: { input: string; expected: string }[];
          references?: Record<string, string>;
        };
        const title = String(cand.title ?? '').trim();
        if (!title || usedSet.has(title.toLowerCase())) continue;
        usedSet.add(title.toLowerCase());

        const { data: qRow } = await admin
          .from('questions')
          .insert({
            institution_id: course.institution_id,
            course_id: course.id,
            kind: 'endsem',
            assessment_id: assess.id,
            co_code: cand.co_code ?? 'CO1',
            difficulty: cand.difficulty ?? 'medium',
            title,
            statement: cand.statement ?? title,
            input_spec: cand.input_spec ?? '',
            output_spec: cand.output_spec ?? '',
            constraints: cand.constraints ?? '',
            starter_code: cand.starter_code ?? {},
            status: 'candidate',
            source: 'ai',
            valid: judgeUrl ? null : true,
            created_by: authData.user.id,
          })
          .select('id')
          .single();

        if (!qRow) continue;

        const tcRows = [
          ...(cand.visible_tests ?? []).map((tc, i) => ({
            institution_id: course.institution_id,
            question_id: qRow.id,
            ord: i + 1,
            input: tc.input,
            expected: tc.expected,
            hidden: false,
            marks: marksPerTest,
          })),
          ...(cand.hidden_tests ?? []).map((tc, i) => ({
            institution_id: course.institution_id,
            question_id: qRow.id,
            ord: i + 10,
            input: tc.input,
            expected: tc.expected,
            hidden: true,
            marks: marksPerTest,
          })),
        ];
        if (tcRows.length > 0) await admin.from('test_cases').insert(tcRows);

        const refRows = Object.entries(cand.references ?? {}).map(([lang, code]) => ({
          institution_id: course.institution_id,
          question_id: qRow.id,
          lang,
          code,
        }));
        if (refRows.length > 0) await admin.from('reference_solutions').insert(refRows);

        await admin.from('assessment_questions').insert({
          institution_id: course.institution_id,
          assessment_id: assess.id,
          question_id: qRow.id,
          approved: false,
        });

        if (judgeUrl && tcRows.length > 0 && cand.references) {
          const valRes = await validateQuestionWithRunner({
            allowedLangs,
            tests: tcRows,
            references: cand.references,
            runTest: (lang, code, tc) =>
              runOnJudge0({ baseUrl: judgeUrl, apiKey: judgeKey, authHeader: judgeHeader, langIds }, lang, code, tc),
          });
          await admin
            .from('questions')
            .update({ valid: valRes.valid, validation_note: valRes.validation_note })
            .eq('id', qRow.id);
        }

        insertedIds.push(String(qRow.id));
      }

      await admin
        .from('assessments')
        .update({ stage: 'generate', rules_locked: true })
        .eq('id', assess.id)
        .eq('stage', 'rules');

      await admin.from('ai_runs').update({ status: 'completed' }).eq('id', runId);
      return json({ question_ids: insertedIds, run_id: runId }, 200, origin);
    }

    // kind === 'bank'
    const part = parsed.data.part ?? null;
    const preSampleIn = parsed.data.pre_sample ?? null;

    const extractBankChunk = (raw: unknown): unknown[] => {
      const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
      const arr = obj?.items ?? obj?.questions ?? obj?.pre ?? obj?.post ?? raw;
      if (!Array.isArray(arr) || arr.length < 18) {
        throw new Error('invalid_ai_shape');
      }
      return arr;
    };

    const userCtx = `Course: ${course.code} ${course.title}\nSession S${session.n}: ${session.topic}\nCO: ${coRow?.code ?? 'CO1'}, BTL L${session.btl}`;

    // part === 'pre' OR full (legacy) — generate pre bank (2 chunks)
    if (part === 'pre' || part === null) {
      const chunkA = await callLlmJson(
        {
          task: 'bank',
          system: 'You are XeIO Assist. Return ONLY valid JSON {"items":[...]}. Generate 24 Pre-test MCQs (part 1, syntax and definitions): 8 easy, 8 medium, 8 hard. Each item: {"level":"easy|medium|hard","stem":"...","options":["A","B","C","D"],"answer":0}. Keep stems short.',
          user: userCtx,
          maxTokens: 4096,
        },
        extractBankChunk,
      );
      const chunkB = await callLlmJson(
        {
          task: 'bank',
          system: 'You are XeIO Assist. Return ONLY valid JSON {"items":[...]}. Generate 24 Pre-test MCQs (part 2, conceptual and rules): 8 easy, 8 medium, 8 hard. Each item: {"level":"easy|medium|hard","stem":"...","options":["A","B","C","D"],"answer":0}. Keep stems short.',
          user: userCtx,
          maxTokens: 4096,
        },
        extractBankChunk,
      );
      const preItems = validateSingleBank([...chunkA, ...chunkB]);

      // If part === 'pre', save pre-bank rows and return sample to caller
      if (part === 'pre') {
        await admin.from('bank_items').delete().eq('session_id', session.id).eq('bank', 'pre');
        const rows = preItems.map((item) => ({
          institution_id: course.institution_id,
          session_id: session.id,
          bank: 'pre' as const,
          level: item.level,
          stem: item.stem,
          options: item.options,
          answer: item.answer,
          approved: false,
        }));
        const { error: insertErr } = await admin.from('bank_items').insert(rows);
        if (insertErr) throw new Error('db_insert_failed');
        await admin.from('ai_runs').update({ status: 'completed' }).eq('id', runId);
        await admin.rpc('audit', {
          p_action: 'ai_generate_bank',
          p_object_type: 'session',
          p_object_id: session.id,
          p_detail: { run_id: runId, part: 'pre', count: rows.length },
          p_institution_id: course.institution_id,
          p_actor_id: authData.user.id,
        });
        return json(
          { part: 'pre', count: rows.length, run_id: runId, pre_sample: preItems.slice(0, 12).map((i) => i.stem).join(' | ') },
          200,
          origin,
        );
      }

      // Legacy full-bank path (part === null): continue to generate post
      const preSample = preItems.slice(0, 12).map((i) => i.stem).join(' | ');
      const postChunkA = await callLlmJson(
        { task: 'bank', system: 'You are XeIO Assist. Return ONLY valid JSON {"items":[...]}. Generate 24 Post-test MCQs (part 1, code output and tracing): 8 easy, 8 medium, 8 hard. Zero overlap with pre-test. Each item: {"level":"easy|medium|hard","stem":"...","options":["A","B","C","D"],"answer":0}. Keep stems short.', user: `${userCtx}\nAvoid repeating: ${preSample}`, maxTokens: 4096 },
        extractBankChunk,
      );
      const postChunkB = await callLlmJson(
        { task: 'bank', system: 'You are XeIO Assist. Return ONLY valid JSON {"items":[...]}. Generate 24 Post-test MCQs (part 2, edge cases and debugging): 8 easy, 8 medium, 8 hard. Zero overlap with pre-test. Each item: {"level":"easy|medium|hard","stem":"...","options":["A","B","C","D"],"answer":0}. Keep stems short.', user: `${userCtx}\nAvoid repeating: ${preSample}`, maxTokens: 4096 },
        extractBankChunk,
      );
      const postItems = validateSingleBank([...postChunkA, ...postChunkB]);

      const bankPairAll = validateBankDraft({ pre: preItems, post: postItems });
      await admin.from('bank_items').delete().eq('session_id', session.id);
      const allRows = [
        ...bankPairAll.pre.map((item) => ({ institution_id: course.institution_id, session_id: session.id, bank: 'pre' as const, level: item.level, stem: item.stem, options: item.options, answer: item.answer, approved: false })),
        ...bankPairAll.post.map((item) => ({ institution_id: course.institution_id, session_id: session.id, bank: 'post' as const, level: item.level, stem: item.stem, options: item.options, answer: item.answer, approved: false })),
      ];
      const { error: allErr } = await admin.from('bank_items').insert(allRows);
      if (allErr) throw new Error('db_insert_failed');
      await admin.rpc('refresh_session_status', { p_session_id: session.id });
      await admin.from('ai_runs').update({ status: 'completed' }).eq('id', runId);
      await admin.rpc('audit', { p_action: 'ai_generate_bank', p_object_type: 'session', p_object_id: session.id, p_detail: { run_id: runId, count: allRows.length }, p_institution_id: course.institution_id, p_actor_id: authData.user.id });
      return json({ count: allRows.length, run_id: runId }, 200, origin);
    }

    // part === 'post'
    const preSamplePost = preSampleIn ?? '';
    const postChunkA = await callLlmJson(
      { task: 'bank', system: 'You are XeIO Assist. Return ONLY valid JSON {"items":[...]}. Generate 24 Post-test MCQs (part 1, code output and tracing): 8 easy, 8 medium, 8 hard. Zero overlap with pre-test. Each item: {"level":"easy|medium|hard","stem":"...","options":["A","B","C","D"],"answer":0}. Keep stems short.', user: `${userCtx}\nAvoid repeating: ${preSamplePost}`, maxTokens: 4096 },
      extractBankChunk,
    );
    const postChunkB = await callLlmJson(
      { task: 'bank', system: 'You are XeIO Assist. Return ONLY valid JSON {"items":[...]}. Generate 24 Post-test MCQs (part 2, edge cases and debugging): 8 easy, 8 medium, 8 hard. Zero overlap with pre-test. Each item: {"level":"easy|medium|hard","stem":"...","options":["A","B","C","D"],"answer":0}. Keep stems short.', user: `${userCtx}\nAvoid repeating: ${preSamplePost}`, maxTokens: 4096 },
      extractBankChunk,
    );
    const rawPost = [...postChunkA, ...postChunkB];

    // Fetch existing pre-bank so we can drop any near-identical stems before slicing 15/level
    const { data: existingPre } = await admin.from('bank_items').select('stem, level, options, answer').eq('session_id', session.id).eq('bank', 'pre');
    const preStems = (existingPre ?? []).map((r) => String(r.stem ?? ''));
    const dedupedPost = preStems.length > 0
      ? rawPost.filter((entry) => {
          const stem = entry && typeof entry === 'object' ? String((entry as Record<string, unknown>).stem ?? '') : '';
          return !preStems.some((ps) => tokenSimilarity(stem, ps) >= 0.9);
        })
      : rawPost;

    let postItems;
    try {
      postItems = validateSingleBank(dedupedPost);
    } catch {
      // If filtering left < 15 in a level, keep the unfiltered 45 so faculty can review/edit any overlap in the UI
      postItems = validateSingleBank(rawPost);
    }

    await admin.from('bank_items').delete().eq('session_id', session.id).eq('bank', 'post');
    const postRows = postItems.map((item) => ({
      institution_id: course.institution_id,
      session_id: session.id,
      bank: 'post' as const,
      level: item.level,
      stem: item.stem,
      options: item.options,
      answer: item.answer,
      approved: false,
    }));
    const { error: postErr } = await admin.from('bank_items').insert(postRows);
    if (postErr) throw new Error('db_insert_failed');
    await admin.rpc('refresh_session_status', { p_session_id: session.id });
    await admin.from('ai_runs').update({ status: 'completed' }).eq('id', runId);
    await admin.rpc('audit', {
      p_action: 'ai_generate_bank',
      p_object_type: 'session',
      p_object_id: session.id,
      p_detail: { run_id: runId, part: 'post', count: postRows.length },
      p_institution_id: course.institution_id,
      p_actor_id: authData.user.id,
    });
    return json({ part: 'post', count: postRows.length, run_id: runId }, 200, origin);
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'validation_failed';
    await admin.rpc('refund_ai_credit', {
      p_run_id: runId,
      p_reason: reason,
    });
    return json({ error: reason }, 502, origin);
  }
}));
