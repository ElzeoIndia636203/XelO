import { z } from 'npm:zod@3.24.2';
import { adminClient, userClient } from '../_shared/clients.ts';
import { json, readJsonBody, withHandler } from '../_shared/http.ts';
import type { AllowedLang } from '../_shared/judge.ts';
import { resolveLanguageIds, runOnJudge0 } from '../_shared/judge0.ts';
import { validateQuestionWithRunner } from '../_shared/validate.ts';

const TestCaseSchema = z.object({
  input: z.string(),
  expected: z.string(),
});

const BodySchema = z.union([
  z.object({
    question_id: z.string().uuid(),
  }),
  z.object({
    draft: z.object({
      course_id: z.string().uuid(),
      allowed_langs: z.array(z.string()).min(1).max(6),
      visible_tests: z.array(TestCaseSchema).min(1).max(20),
      hidden_tests: z.array(TestCaseSchema).min(1).max(20),
      references: z.record(z.string()),
    }),
  }),
]);

Deno.serve(withHandler(async (req: Request, { origin }) => {
  const parsedBody = await readJsonBody<unknown>(req, 64 * 1024);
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

  if ('draft' in parsed.data) {
    const { draft } = parsed.data;
    const { data: course } = await admin
      .from('courses')
      .select('id, faculty_id')
      .eq('id', draft.course_id)
      .single();

    if (!course || course.faculty_id !== authData.user.id) {
      return json({ error: 'forbidden' }, 403, origin);
    }

    const judgeUrl = Deno.env.get('JUDGE0_URL');
    if (!judgeUrl) {
      return json({ error: 'runner_not_configured' }, 503, origin);
    }

    const langIds = resolveLanguageIds(Deno.env.get('JUDGE0_LANG_IDS'));
    const judgeKey = Deno.env.get('JUDGE0_API_KEY') ?? undefined;
    const judgeHeader = Deno.env.get('JUDGE0_AUTH_HEADER') ?? 'X-Auth-Token';

    const tests: Array<{ ord: number; input: string; expected: string; hidden: boolean }> = [
      ...draft.visible_tests.map((tc, idx) => ({ ord: idx + 1, input: tc.input, expected: tc.expected, hidden: false })),
      ...draft.hidden_tests.map((tc, idx) => ({ ord: idx + 1, input: tc.input, expected: tc.expected, hidden: true })),
    ];
    const refMap = new Map<AllowedLang, string>();
    for (const [k, v] of Object.entries(draft.references)) {
      if (typeof v === 'string' && v.trim()) {
        const lang = k.trim().toLowerCase() as AllowedLang;
        refMap.set(lang, v);
      }
    }
    const references = Object.fromEntries(refMap) as Partial<Record<AllowedLang, string>>;

    const draftLangs = draft.allowed_langs as AllowedLang[];
    const draftRefLangs = draftLangs.filter((l) => Boolean(refMap.get(l)?.trim()));

    const result = await validateQuestionWithRunner({
      allowedLangs: draftRefLangs.length > 0 ? draftRefLangs : draftLangs,
      tests,
      references,
      delayBetweenCasesMs: 350,
      runTest: (lang, code, tc) =>
        runOnJudge0(
          { baseUrl: judgeUrl, apiKey: judgeKey, authHeader: judgeHeader, langIds },
          lang,
          code,
          tc,
        ),
    });

    return json(result, 200, origin);
  }

  const { data: question } = await admin
    .from('questions')
    .select('id, course_id, session_id, institution_id')
    .eq('id', parsed.data.question_id)
    .single();

  if (!question) {
    return json({ error: 'not_found' }, 404, origin);
  }

  const { data: course } = await admin
    .from('courses')
    .select('id, faculty_id, allowed_langs')
    .eq('id', question.course_id)
    .single();

  if (!course || course.faculty_id !== authData.user.id) {
    return json({ error: 'forbidden' }, 403, origin);
  }

  const judgeUrl = Deno.env.get('JUDGE0_URL');
  if (!judgeUrl) {
    return json({ error: 'runner_not_configured' }, 503, origin);
  }

  const [{ data: testRows }, { data: refRows }] = await Promise.all([
    admin
      .from('test_cases')
      .select('ord, input, expected, hidden')
      .eq('question_id', question.id)
      .order('ord'),
    admin
      .from('reference_solutions')
      .select('lang, code')
      .eq('question_id', question.id),
  ]);

  const refMap = new Map<AllowedLang, string>();
  for (const r of refRows ?? []) {
    const lang = r.lang as AllowedLang;
    refMap.set(lang, r.code);
  }
  const references = Object.fromEntries(refMap) as Partial<Record<AllowedLang, string>>;

  const langIds = resolveLanguageIds(Deno.env.get('JUDGE0_LANG_IDS'));
  const judgeKey = Deno.env.get('JUDGE0_API_KEY') ?? undefined;
  const judgeHeader = Deno.env.get('JUDGE0_AUTH_HEADER') ?? 'X-Auth-Token';

  const courseLangs = (course.allowed_langs ?? ['c']) as AllowedLang[];
  const availableRefLangs = courseLangs.filter((l) => Boolean(refMap.get(l)?.trim()));

  const runValidation = () =>
    validateQuestionWithRunner({
      allowedLangs: availableRefLangs.length > 0 ? availableRefLangs : courseLangs,
      tests: (testRows ?? []) as Array<{ ord: number; input: string; expected: string; hidden: boolean }>,
      references,
      delayBetweenCasesMs: 350,
      runTest: (lang, code, tc) =>
        runOnJudge0(
          { baseUrl: judgeUrl, apiKey: judgeKey, authHeader: judgeHeader, langIds },
          lang,
          code,
          tc,
        ),
    });

  let result = await runValidation();
  if (!result.valid && result.failure_detail?.is_transient) {
    await new Promise((r) => setTimeout(r, 1500));
    result = await runValidation();
  }

  const updatePatch: { valid: boolean; validation_note: string; status?: 'candidate' } = {
    valid: result.valid,
    validation_note: result.validation_note,
  };
  if (!result.valid) {
    updatePatch.status = 'candidate';
  }

  await admin
    .from('questions')
    .update(updatePatch)
    .eq('id', question.id);

  let sessionStatus: string | null = null;
  if (question.session_id) {
    const { data: refreshed } = await admin.rpc('refresh_session_status', {
      p_session_id: question.session_id,
    });
    sessionStatus = (refreshed as string | null) ?? null;
  }

  return json({ ...result, session_status: sessionStatus }, 200, origin);
}));
