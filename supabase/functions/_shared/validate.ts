import type { AllowedLang, ExecutedTestOutcome } from './judge.ts';

export interface ValidateTestSpec {
  ord: number;
  input: string;
  expected: string;
  hidden: boolean;
}

export interface ValidationResult {
  valid: boolean;
  validation_note: string;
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
        };
      }
      if (!outcome || !outcome.passed) {
        return {
          valid: false,
          validation_note: `${lang} failed ${tc.hidden ? 'hidden ' : ''}case ${tc.ord}: ${outcome?.status ?? 'wrong_answer'}`,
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
