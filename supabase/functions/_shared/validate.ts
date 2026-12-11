import type { AllowedLang, ExecutedTestOutcome } from './judge.ts';

export interface ValidateTestSpec {
  ord: number;
  input: string;
  expected: string;
  hidden: boolean;
}

export interface ValidationFailureDetail {
  lang: AllowedLang;
  hidden: boolean;
  ord: number;
  status: string;
  input: string;
  expected: string;
  actual: string;
  compile_error?: string;
  is_transient: boolean;
}

export interface ValidationResult {
  valid: boolean;
  validation_note: string;
  failure_detail?: ValidationFailureDetail;
}

function isTransientMsg(text: string): boolean {
  return /429|judge_unavailable|timeout|timed out|circuit/i.test(text);
}

export async function validateQuestionWithRunner(params: {
  allowedLangs: readonly AllowedLang[];
  tests: readonly ValidateTestSpec[];
  references: Partial<Record<AllowedLang, string>>;
  runTest: (lang: AllowedLang, code: string, tc: ValidateTestSpec) => Promise<ExecutedTestOutcome>;
  delayBetweenCasesMs?: number;
}): Promise<ValidationResult> {
  if (params.allowedLangs.length === 0) {
    return { valid: false, validation_note: 'No allowed languages configured on course' };
  }
  if (params.tests.length === 0) {
    return { valid: false, validation_note: 'No test cases defined' };
  }

  const paceMs = params.delayBetweenCasesMs ?? 0;
  const refMap = new Map<string, string>(Object.entries(params.references));
  for (const lang of params.allowedLangs) {
    const code = refMap.get(lang)?.trim();
    if (!code) {
      return {
        valid: false,
        validation_note: `Missing reference solution for ${lang}`,
      };
    }

    // Run test cases sequentially so Judge0 is never flooded with parallel bursts (prevents HTTP 429)
    for (let idx = 0; idx < params.tests.length; idx += 1) {
      const tc = params.tests.at(idx);
      if (!tc) continue;
      let outcome: ExecutedTestOutcome | null = null;
      let errMsg: string | null = null;
      try {
        outcome = await params.runTest(lang, code, tc);
      } catch (err) {
        errMsg = err instanceof Error ? err.message : 'runner_error';
      }

      if (errMsg !== null) {
        return {
          valid: false,
          validation_note: `${lang} failed ${tc.hidden ? 'hidden ' : ''}case ${tc.ord}: ${errMsg}`,
          failure_detail: {
            lang,
            hidden: tc.hidden,
            ord: tc.ord,
            status: errMsg,
            input: tc.input,
            expected: tc.expected,
            actual: '',
            is_transient: isTransientMsg(errMsg),
          },
        };
      }
      if (!outcome || !outcome.passed) {
        const statusText = outcome?.status ?? 'wrong_answer';
        return {
          valid: false,
          validation_note: `${lang} failed ${tc.hidden ? 'hidden ' : ''}case ${tc.ord}: ${statusText}`,
          failure_detail: {
            lang,
            hidden: tc.hidden,
            ord: tc.ord,
            status: statusText,
            input: tc.input,
            expected: tc.expected,
            actual: outcome?.actual ?? '',
            compile_error: outcome?.compile_error,
            is_transient: isTransientMsg(statusText),
          },
        };
      }

      if (paceMs > 0 && idx + 1 < params.tests.length) {
        await new Promise((r) => setTimeout(r, paceMs));
      }
    }
  }

  return {
    valid: true,
    validation_note: `Passed all ${params.tests.length} cases in ${params.allowedLangs.join(', ')}`,
  };
}
