import { z } from 'npm:zod@3.24.2';
import { adminClient, userClient } from '../_shared/clients.ts';
import { json, readJsonBody, withHandler } from '../_shared/http.ts';
import {
  computeInstantQuestionScore,
  mapAuthorizeRunError,
  parseRunRequest,
  toResult,
  type ExecutedTestOutcome,
  type TestCaseSpec,
} from '../_shared/judge.ts';
import { resolveLanguageIds, runCasesWithConcurrency, runOnJudge0 } from '../_shared/judge0.ts';
import { checkRateLimit } from '../_shared/rate-limit.ts';

const BodySchema = z.object({
  question_id: z.string().min(1).max(100),
  lang: z.enum(['c', 'cpp', 'java', 'python', 'rust', 'go']),
  code: z.string().min(1).max(50_000),
  mode: z.enum(['run', 'submit']),
  context: z.enum(['lab', 'exam', 'instant', 'practice', 'sandbox']),
  paper_id: z.string().uuid().nullable().optional(),
  stdin: z.string().max(10_000).optional(),
});

const RATE_WINDOW_MS = 60_000;
const RATE_MAX_RUNS = 20;

Deno.serve(withHandler(async (req: Request, { origin }) => {
  const parsedBody = await readJsonBody<unknown>(req, 128 * 1024);
  if (!parsedBody.ok) {
    return parsedBody.res;
  }

  const authHeader = req.headers.get('authorization');
  if (!authHeader) {
    return json({ error: 'forbidden' }, 401, origin);
  }

  const zodRes = BodySchema.safeParse(parsedBody.data);
  if (!zodRes.success) {
    return json({ error: 'invalid_input' }, 400, origin);
  }

  const uClient = userClient(authHeader);
  const { data: authData, error: authErr } = await uClient.auth.getUser();
  if (authErr || !authData.user) {
    return json({ error: 'forbidden' }, 401, origin);
  }

  const admin = adminClient();

  // Atomic per-user rate limit across all contexts (instant, lab, exam)
  const rate = await checkRateLimit(admin, {
    endpoint: 'run-code',
    req,
    userId: authData.user.id,
    windowSeconds: Math.round(RATE_WINDOW_MS / 1000),
    max: RATE_MAX_RUNS,
    failClosed: false,
  });
  if (!rate.allowed) {
    return json({ error: 'rate_limited' }, 429, origin);
  }

  if (zodRes.data.context === 'sandbox') {
    const judgeUrl = Deno.env.get('JUDGE0_URL');
    if (!judgeUrl) {
      return json({ error: 'runner_not_configured' }, 503, origin);
    }
    const cfg = {
      baseUrl: judgeUrl,
      apiKey: Deno.env.get('JUDGE0_API_KEY') ?? undefined,
      authHeader: Deno.env.get('JUDGE0_AUTH_HEADER') ?? 'X-Auth-Token',
      langIds: resolveLanguageIds(Deno.env.get('JUDGE0_LANG_IDS')),
    };
    try {
      const outcome = await runOnJudge0(cfg, zodRes.data.lang, zodRes.data.code, {
        ord: 1,
        input: zodRes.data.stdin ?? '',
        expected: '',
      });
      const verdict =
        outcome.status === 'accepted' || outcome.status === 'wrong_answer'
          ? 'ran'
          : outcome.status;
      return json(
        {
          verdict,
          stdout: outcome.compile_error ? '' : outcome.actual,
          compile_error: outcome.compile_error ?? '',
          runtime_ms: outcome.time_ms,
          memory_kb: outcome.memory_kb,
        },
        200,
        origin,
      );
    } catch {
      return json({ error: 'judge_unavailable' }, 503, origin);
    }
  }

  if (zodRes.data.context === 'instant') {
    const attemptId = zodRes.data.paper_id;
    if (!attemptId) {
      return json({ error: 'invalid_input' }, 400, origin);
    }

    await admin.rpc('advance_expired_instant_questions', { p_attempt_id: attemptId });

    const { data: attempt } = await admin
      .from('instant_test_attempts')
      .select('id, test_id, student_id, submitted_at, ended_reason, assigned_question_ids, current_idx, locked_idx, question_started_at, answers, pretest_score, viva_score, coding_override_score')
      .eq('id', attemptId)
      .single();
    if (!attempt || attempt.student_id !== authData.user.id) {
      return json({ error: 'forbidden' }, 403, origin);
    }
    if (attempt.ended_reason && attempt.ended_reason !== 'time_expired' && attempt.ended_reason !== 'completed') {
      return json({ error: 'forbidden' }, 403, origin);
    }

    const assignedIds = (attempt.assigned_question_ids ?? []) as string[];
    const qIdx = assignedIds.indexOf(zodRes.data.question_id);
    if (assignedIds.length > 0 && qIdx < 0) {
      return json({ error: 'forbidden' }, 403, origin);
    }

    const { data: progressRaw } = await admin.rpc('instant_attempt_progress_json', {
      p_attempt_id: attempt.id,
    });
    const progress = (progressRaw ?? {}) as {
      locked_idx?: number[];
      deadlines?: Record<string, string>;
    };
    const lockedIdxList = Array.isArray(progress.locked_idx)
      ? progress.locked_idx
      : ((attempt.locked_idx as number[] | null) ?? []);
    const qDeadlineStr = progress.deadlines?.[String(Math.max(0, qIdx))];
    const qDeadlineMs = qDeadlineStr ? new Date(qDeadlineStr).getTime() : null;
    const nowMs = Date.now();
    const withinSubmitGrace =
      zodRes.data.mode === 'submit' &&
      qDeadlineMs !== null &&
      nowMs >= qDeadlineMs &&
      nowMs <= qDeadlineMs + 10_000 &&
      !((attempt.answers as Record<string, { marks_awarded?: unknown }> | null)?.[zodRes.data.question_id]?.marks_awarded !== undefined);

    if (attempt.submitted_at && !withinSubmitGrace) {
      return json({ error: 'already_submitted' }, 409, origin);
    }
    if (lockedIdxList.includes(qIdx) && !withinSubmitGrace) {
      return json({ error: 'question_locked' }, 403, origin);
    }
    if (qDeadlineMs !== null && nowMs > qDeadlineMs && !withinSubmitGrace) {
      return json({ error: 'question_time_over' }, 403, origin);
    }

    const { data: testRow } = await admin
      .from('instant_tests')
      .select('id, status, allowed_langs, visible_marks, hidden_marks, questions, active')
      .eq('id', attempt.test_id)
      .single();
    if (!testRow || !testRow.active || testRow.status !== 'active') {
      return json({ error: 'test_closed' }, 403, origin);
    }
    if (!(testRow.allowed_langs as string[]).includes(zodRes.data.lang)) {
      return json({ error: 'unsupported_language' }, 400, origin);
    }

    const qList = (testRow.questions ?? []) as Array<{
      id: string;
      marks?: number;
      visible_marks?: number;
      hidden_marks?: number;
      visible_tests?: Array<{ input: string; expected: string }>;
      hidden_tests?: Array<{ input: string; expected: string }>;
    }>;
    const q = qList.find((item) => item.id === zodRes.data.question_id);
    if (!q) {
      return json({ error: 'not_found' }, 404, origin);
    }

    const judgeUrl = Deno.env.get('JUDGE0_URL');
    if (!judgeUrl) {
      return json({ error: 'runner_not_configured' }, 503, origin);
    }
    const cfg = {
      baseUrl: judgeUrl,
      apiKey: Deno.env.get('JUDGE0_API_KEY') ?? undefined,
      authHeader: Deno.env.get('JUDGE0_AUTH_HEADER') ?? 'X-Auth-Token',
      langIds: resolveLanguageIds(Deno.env.get('JUDGE0_LANG_IDS')),
    };

    const visSpecs: TestCaseSpec[] = (q.visible_tests ?? []).map((t, i) => ({
      ord: i + 1,
      input: t.input,
      expected: t.expected,
    }));
    const hidSpecs: TestCaseSpec[] = (q.hidden_tests ?? []).map((t, i) => ({
      ord: i + 1,
      input: t.input,
      expected: t.expected,
    }));

    let visibleOutcomes: ExecutedTestOutcome[];
    let hiddenOutcomes: ExecutedTestOutcome[] = [];
    try {
      visibleOutcomes = await runCasesWithConcurrency(cfg, zodRes.data.lang, zodRes.data.code, visSpecs, 3);
      if (zodRes.data.mode === 'submit') {
        hiddenOutcomes = await runCasesWithConcurrency(cfg, zodRes.data.lang, zodRes.data.code, hidSpecs, 3);
      }
    } catch {
      return json({ error: 'judge_unavailable' }, 503, origin);
    }

    const result = toResult(zodRes.data.mode, visibleOutcomes, hiddenOutcomes, hidSpecs.length);

    if (zodRes.data.mode === 'submit') {
      const visPassed = visibleOutcomes.filter((o) => o.passed).length;
      const hidPassed = hiddenOutcomes.filter((o) => o.passed).length;
      const visPool = Number(q.visible_marks ?? testRow.visible_marks ?? 0);
      const hidPool = Number(q.hidden_marks ?? testRow.hidden_marks ?? 0);
      const qMarksCap = Number(q.marks ?? visPool + hidPool);
      const scored = computeInstantQuestionScore({
        visPassed,
        visTotal: visSpecs.length,
        hidPassed,
        hidTotal: hidSpecs.length,
        visPool,
        hidPool,
        questionMarksCap: qMarksCap,
      });

      const { error: recErr } = await admin.rpc('record_instant_submission', {
        p_attempt_id: attempt.id,
        p_question_id: q.id,
        p_patch: {
          lang: zodRes.data.lang,
          code: zodRes.data.code,
          visible_passed: visPassed,
          visible_total: visSpecs.length,
          hidden_passed: hidPassed,
          hidden_total: hidSpecs.length,
          visible_marks_earned: scored.visibleMarksEarned,
          hidden_marks_earned: scored.hiddenMarksEarned,
          marks_awarded: scored.marksAwarded,
        },
      });
      if (recErr) {
        return json({ error: 'submission_failed' }, 500, origin);
      }
    }

    return json(result, 200, origin);
  }

  if (zodRes.data.context === 'practice') {
    const setId = zodRes.data.paper_id;
    if (!setId) {
      return json({ error: 'invalid_input' }, 400, origin);
    }

    const { data: pSet } = await admin
      .from('practice_sets')
      .select('id, course_id, published, allowed_langs, questions')
      .eq('id', setId)
      .maybeSingle<{
        id: string;
        course_id: string;
        published: boolean;
        allowed_langs: string[];
        questions: Array<{
          id: string;
          visible_tests?: Array<{ input: string; expected: string }>;
          hidden_tests?: Array<{ input: string; expected: string }>;
        }>;
      }>();

    if (!pSet || !pSet.published) {
      return json({ error: 'not_found' }, 404, origin);
    }

    const { data: enrolled } = await admin
      .from('enrollments')
      .select('id')
      .eq('course_id', pSet.course_id)
      .eq('student_id', authData.user.id)
      .limit(1)
      .maybeSingle();

    if (!enrolled) {
      const { data: cRow } = await admin
        .from('courses')
        .select('faculty_id')
        .eq('id', pSet.course_id)
        .maybeSingle();
      if (cRow?.faculty_id !== authData.user.id) {
        return json({ error: 'forbidden' }, 403, origin);
      }
    }

    if (!(pSet.allowed_langs ?? []).includes(zodRes.data.lang)) {
      return json({ error: 'lang_not_allowed' }, 400, origin);
    }

    const q = (pSet.questions ?? []).find((x) => x.id === zodRes.data.question_id);
    if (!q) {
      return json({ error: 'not_found' }, 404, origin);
    }

    const judgeUrl = Deno.env.get('JUDGE0_URL');
    if (!judgeUrl) {
      return json({ error: 'runner_not_configured' }, 503, origin);
    }
    const cfg = {
      baseUrl: judgeUrl,
      apiKey: Deno.env.get('JUDGE0_API_KEY') ?? undefined,
      authHeader: Deno.env.get('JUDGE0_AUTH_HEADER') ?? 'X-Auth-Token',
      langIds: resolveLanguageIds(Deno.env.get('JUDGE0_LANG_IDS')),
    };

    const visSpecs: TestCaseSpec[] = (q.visible_tests ?? []).map((t, i) => ({
      ord: i + 1,
      input: t.input,
      expected: t.expected,
    }));
    const hidSpecs: TestCaseSpec[] = (q.hidden_tests ?? []).map((t, i) => ({
      ord: i + 1,
      input: t.input,
      expected: t.expected,
    }));

    let visibleOutcomes: ExecutedTestOutcome[];
    let hiddenOutcomes: ExecutedTestOutcome[] = [];
    try {
      visibleOutcomes = await runCasesWithConcurrency(cfg, zodRes.data.lang, zodRes.data.code, visSpecs, 3);
      if (zodRes.data.mode === 'submit') {
        hiddenOutcomes = await runCasesWithConcurrency(cfg, zodRes.data.lang, zodRes.data.code, hidSpecs, 3);
      }
    } catch {
      return json({ error: 'judge_unavailable' }, 503, origin);
    }

    const result = toResult(zodRes.data.mode, visibleOutcomes, hiddenOutcomes, hidSpecs.length);

    if (zodRes.data.mode === 'submit' && enrolled) {
      const visPassed = visibleOutcomes.filter((o) => o.passed).length;
      const hidPassed = hiddenOutcomes.filter((o) => o.passed).length;
      const solved = hidSpecs.length > 0 ? hidPassed >= hidSpecs.length : visPassed >= visSpecs.length;
      const { error: recErr } = await admin.rpc('record_practice_submission', {
        p_set_id: pSet.id,
        p_student_id: authData.user.id,
        p_question_id: q.id,
        p_patch: {
          lang: zodRes.data.lang,
          code: zodRes.data.code,
          visible_passed: visPassed,
          visible_total: visSpecs.length,
          hidden_passed: hidPassed,
          hidden_total: hidSpecs.length,
          solved,
        },
      });
      if (recErr) {
        return json({ error: 'submission_failed' }, 500, origin);
      }
    }

    return json(result, 200, origin);
  }

  let input;
  try {
    input = parseRunRequest(zodRes.data as { question_id: string; lang: 'c' | 'cpp' | 'java' | 'python' | 'rust' | 'go'; code: string; mode: 'run' | 'submit'; context: 'lab' | 'exam'; paper_id?: string | null });
  } catch {
    return json({ error: 'invalid_input' }, 400, origin);
  }

  const { data: authRun, error: runErr } = await admin.rpc('authorize_run', {
    p_user_id: authData.user.id,
    p_question_id: input.question_id,
    p_context: input.context,
    p_mode: input.mode,
    p_paper_id: input.paper_id,
  });

  if (runErr || !authRun) {
    const mapped = mapAuthorizeRunError(runErr?.message);
    return json({ error: mapped.code }, mapped.status, origin);
  }

  const runAuth = authRun as {
    institution_id: string;
    course_id: string;
    session_id: string | null;
    session_run_id: string | null;
    allowed_langs: string[];
    visible_tests: TestCaseSpec[];
    hidden_tests: TestCaseSpec[];
  };

  if (!runAuth.allowed_langs.includes(input.lang)) {
    return json({ error: 'unsupported_language' }, 400, origin);
  }

  const judgeUrl = Deno.env.get('JUDGE0_URL');
  if (!judgeUrl) {
    return json({ error: 'runner_not_configured' }, 503, origin);
  }

  const langIds = resolveLanguageIds(Deno.env.get('JUDGE0_LANG_IDS'));
  const judgeKey = Deno.env.get('JUDGE0_API_KEY') ?? undefined;
  const judgeHeader = Deno.env.get('JUDGE0_AUTH_HEADER') ?? 'X-Auth-Token';

  const cfg = {
    baseUrl: judgeUrl,
    apiKey: judgeKey,
    authHeader: judgeHeader,
    langIds,
  };

  let visibleOutcomes: ExecutedTestOutcome[];
  let hiddenOutcomes: ExecutedTestOutcome[] = [];
  try {
    visibleOutcomes = await runCasesWithConcurrency(cfg, input.lang, input.code, runAuth.visible_tests, 3);
    if (input.mode === 'submit') {
      hiddenOutcomes = await runCasesWithConcurrency(cfg, input.lang, input.code, runAuth.hidden_tests, 3);
    }
  } catch {
    return json({ error: 'judge_unavailable' }, 503, origin);
  }

  const result = toResult(
    input.mode,
    visibleOutcomes,
    hiddenOutcomes,
    runAuth.hidden_tests.length,
  );

  const visMap = new Map(visibleOutcomes.map((o) => [o.ord, o]));
  const hidMap = new Map(hiddenOutcomes.map((o) => [o.ord, o]));
  const earnedMarks =
    runAuth.visible_tests.reduce(
      (sum, tc) => sum + (visMap.get(tc.ord)?.passed ? tc.marks ?? 5 : 0),
      0,
    ) +
    (input.mode === 'submit'
      ? runAuth.hidden_tests.reduce(
          (sum, tc) => sum + (hidMap.get(tc.ord)?.passed ? tc.marks ?? 5 : 0),
          0,
        )
      : 0);

  await admin.from('submissions').insert({
    institution_id: runAuth.institution_id,
    course_id: runAuth.course_id,
    session_id: runAuth.session_id,
    session_run_id: runAuth.session_run_id,
    exam_paper_id: input.context === 'exam' ? input.paper_id : null,
    student_id: authData.user.id,
    question_id: input.question_id,
    context: input.context,
    mode: input.mode,
    lang: input.lang,
    code: input.code,
    visible_passed: result.visible_passed,
    visible_total: result.visible_total,
    hidden_passed: result.hidden_passed,
    hidden_total: result.hidden_total,
    marks: earnedMarks,
    verdict: result.verdict,
    runtime_ms: result.runtime_ms,
    memory_kb: result.memory_kb,
  });

  return json(result, 200, origin);
}));
