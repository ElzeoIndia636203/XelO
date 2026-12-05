import type { AllowedLang } from './judge.ts';

export interface DraftOutcome {
  code: string;
  statement: string;
  btl: number;
  unit: number;
}

export interface DraftCoPoEntry {
  co: string;
  po: string;
  level: number;
}

export interface OutcomesDraft {
  outcomes: DraftOutcome[];
  map: DraftCoPoEntry[];
}

export type StudentSyllabusLevel = 'ug_basic' | 'ug_advanced' | 'pg_advanced';

export interface SyllabusUnitDraft {
  unit: number;
  co: string;
  title: string;
  topics: string[];
  hours: number;
}

export interface CourseSyllabusDraft {
  syllabus_title: string;
  level_summary: string;
  units: SyllabusUnitDraft[];
  outcomes: DraftOutcome[];
  map: DraftCoPoEntry[];
}

export interface DraftTestCase {
  input: string;
  expected: string;
}

export interface LabCandidateDraft {
  title: string;
  statement: string;
  input_spec: string;
  output_spec: string;
  constraints: string;
  difficulty: 'easy' | 'medium' | 'hard';
  co_code: string;
  visible_tests: DraftTestCase[];
  hidden_tests: DraftTestCase[];
  references: Partial<Record<AllowedLang, string>>;
}

export interface DraftBankItem {
  level: 'easy' | 'medium' | 'hard';
  stem: string;
  options: string[];
  answer: number;
}

export interface BankPairDraft {
  pre: DraftBankItem[];
  post: DraftBankItem[];
}

export interface ClassTaskDraft {
  title: string;
  body: string;
  payload: {
    code?: string;
    options?: string[];
  };
  answer_key: {
    expected?: string;
    accept?: string[];
  };
}

export interface AnnouncementDraft {
  title: string;
  body: string;
}

export interface ReportNarrativeDraft {
  internal_summary: string;
  overall_summary: string;
  bos_suggestions: string;
}

const VALID_LANGS: readonly AllowedLang[] = ['c', 'cpp', 'java', 'python', 'rust', 'go'];
const LEVELS = ['easy', 'medium', 'hard'] as const;

export function tokenSimilarity(a: string, b: string): number {
  const norm = (s: string) =>
    new Set(
      s
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim()
        .split(/\s+/)
        .filter(Boolean),
    );
  const sa = norm(a);
  const sb = norm(b);
  if (sa.size === 0 && sb.size === 0) return 0;
  let inter = 0;
  for (const tok of sa) {
    if (sb.has(tok)) inter++;
  }
  const union = sa.size + sb.size - inter;
  return union === 0 ? 0 : inter / union;
}

export function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1]!.trim() : trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
    }
    throw new Error('invalid_ai_json');
  }
}

export function validateOutcomesDraft(raw: unknown): OutcomesDraft {
  if (!raw || typeof raw !== 'object') {
    throw new Error('invalid_ai_shape');
  }
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.outcomes) || obj.outcomes.length === 0 || obj.outcomes.length > 12) {
    throw new Error('invalid_ai_shape');
  }

  const seenCodes = new Set<string>();
  const outcomes: DraftOutcome[] = [];

  for (const item of obj.outcomes) {
    if (!item || typeof item !== 'object') throw new Error('invalid_ai_shape');
    const row = item as Record<string, unknown>;
    const code = typeof row.code === 'string' ? row.code.trim().toUpperCase() : '';
    const statement = typeof row.statement === 'string' ? row.statement.trim() : '';
    const btl = Number(row.btl);
    const unit = Number(row.unit ?? 1);

    if (
      !/^CO\d{1,2}$/.test(code) ||
      seenCodes.has(code) ||
      statement.length < 5 ||
      !Number.isInteger(btl) ||
      btl < 1 ||
      btl > 6 ||
      !Number.isInteger(unit) ||
      unit < 1 ||
      unit > 10
    ) {
      throw new Error('invalid_ai_shape');
    }
    seenCodes.add(code);
    outcomes.push({ code, statement, btl, unit });
  }

  const rawMap = Array.isArray(obj.map) ? obj.map : [];
  const map: DraftCoPoEntry[] = [];
  for (const entry of rawMap) {
    if (!entry || typeof entry !== 'object') throw new Error('invalid_ai_shape');
    const row = entry as Record<string, unknown>;
    const co = typeof row.co === 'string' ? row.co.trim().toUpperCase() : '';
    const po = typeof row.po === 'string' ? row.po.trim().toUpperCase() : '';
    const level = Number(row.level);

    if (
      !seenCodes.has(co) ||
      !/^(PO|PSO)\d{1,2}$/.test(po) ||
      !Number.isInteger(level) ||
      level < 0 ||
      level > 3
    ) {
      throw new Error('invalid_ai_shape');
    }
    map.push({ co, po, level });
  }

  return { outcomes, map };
}

export function validateCourseSyllabusDraft(raw: unknown): CourseSyllabusDraft {
  if (!raw || typeof raw !== 'object') {
    throw new Error('invalid_ai_shape');
  }
  const obj = raw as Record<string, unknown>;
  const outcomesAndMap = validateOutcomesDraft(raw);

  const syllabusTitle =
    typeof obj.syllabus_title === 'string' && obj.syllabus_title.trim().length >= 3
      ? obj.syllabus_title.trim()
      : 'Course Syllabus';
  const levelSummary =
    typeof obj.level_summary === 'string' ? obj.level_summary.trim() : '';

  if (!Array.isArray(obj.units) || obj.units.length === 0 || obj.units.length > 12) {
    throw new Error('invalid_ai_shape');
  }

  const units: SyllabusUnitDraft[] = obj.units.map((u, idx) => {
    if (!u || typeof u !== 'object') throw new Error('invalid_ai_shape');
    const rec = u as Record<string, unknown>;
    const unitNum = Number.isInteger(Number(rec.unit)) && Number(rec.unit) >= 1 ? Number(rec.unit) : idx + 1;
    const co = typeof rec.co === 'string' && /^CO\d{1,2}$/.test(rec.co.trim().toUpperCase())
      ? rec.co.trim().toUpperCase()
      : outcomesAndMap.outcomes.at(idx)?.code ?? `CO${idx + 1}`;
    const title = typeof rec.title === 'string' ? rec.title.trim() : '';
    const rawTopics = Array.isArray(rec.topics) ? rec.topics : [];
    const topics = rawTopics
      .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
      .map((t) => t.trim());
    const hours = Number.isInteger(Number(rec.hours)) && Number(rec.hours) >= 1 ? Number(rec.hours) : 4;
    if (title.length < 3 || topics.length === 0) {
      throw new Error('invalid_ai_shape');
    }
    return { unit: unitNum, co, title, topics, hours };
  });

  return {
    syllabus_title: syllabusTitle,
    level_summary: levelSummary,
    units,
    outcomes: outcomesAndMap.outcomes,
    map: outcomesAndMap.map,
  };
}

function parseTests(raw: unknown, expectedCount: number): DraftTestCase[] {
  if (!Array.isArray(raw) || raw.length < expectedCount) {
    throw new Error('invalid_ai_shape');
  }
  return raw.slice(0, expectedCount).map((t) => {
    if (!t || typeof t !== 'object') throw new Error('invalid_ai_shape');
    const rec = t as Record<string, unknown>;
    const rawIn = rec.input;
    const rawOut = rec.expected ?? rec.output;
    const input =
      typeof rawIn === 'string'
        ? rawIn
        : typeof rawIn === 'number' || typeof rawIn === 'boolean'
          ? String(rawIn)
          : null;
    const expected =
      typeof rawOut === 'string'
        ? rawOut
        : typeof rawOut === 'number' || typeof rawOut === 'boolean'
          ? String(rawOut)
          : null;
    if (input === null || expected === null) {
      throw new Error('invalid_ai_shape');
    }
    return { input, expected };
  });
}

export function validateLabCandidatesDraft(
  raw: unknown,
  requiredLangs: readonly AllowedLang[] = ['c'],
  existingTitles: readonly string[] = [],
  expectedCount = 4,
): LabCandidateDraft[] {
  const arr = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object'
      ? ((raw as Record<string, unknown>).candidates ?? (raw as Record<string, unknown>).questions)
      : null;
  if (!Array.isArray(arr) || arr.length < expectedCount) {
    throw new Error('invalid_ai_shape');
  }

  const seenTitles = new Set(existingTitles.map((t) => t.trim().toLowerCase()));
  const out: LabCandidateDraft[] = [];

  for (const item of arr.slice(0, expectedCount)) {
    if (!item || typeof item !== 'object') throw new Error('invalid_ai_shape');
    const row = item as Record<string, unknown>;
    const title = typeof row.title === 'string' ? row.title.trim() : '';
    const statement = typeof row.statement === 'string' ? row.statement.trim() : '';
    const rawDiff = typeof row.difficulty === 'string' ? row.difficulty.trim().toLowerCase() : 'medium';
    const difficulty = (LEVELS as readonly string[]).includes(rawDiff) ? rawDiff : 'medium';
    const rawCo = typeof row.co_code === 'string' ? row.co_code.trim().toUpperCase() : 'CO1';
    const coMatch = rawCo.match(/CO\d{1,2}/);
    const coCode = coMatch ? coMatch[0] : 'CO1';

    if (
      title.length < 3 ||
      statement.length < 15 ||
      seenTitles.has(title.toLowerCase())
    ) {
      throw new Error('invalid_ai_shape');
    }
    seenTitles.add(title.toLowerCase());

    const visible_tests = parseTests(row.visible_tests, 2);
    const hidden_tests = parseTests(row.hidden_tests, 3);

    const refMap = new Map<AllowedLang, string>();
    const refObj = row.references ?? row.solutions;
    if (refObj && typeof refObj === 'object') {
      for (const [k, v] of Object.entries(refObj as Record<string, unknown>)) {
        const lang = k.toLowerCase() as AllowedLang;
        if (VALID_LANGS.includes(lang) && typeof v === 'string' && v.trim().length > 0 && v.length <= 50_000) {
          refMap.set(lang, v);
        }
      }
    } else if (typeof row.reference_c === 'string' && row.reference_c.trim().length > 0) {
      refMap.set('c', row.reference_c);
    } else if (typeof row.reference === 'string' && row.reference.trim().length > 0) {
      const firstLang = requiredLangs[0] ?? 'c';
      refMap.set(firstLang, row.reference);
    }

    const langsToCheck = requiredLangs.length > 0 ? requiredLangs : (['c'] as const);
    for (const lang of langsToCheck) {
      if (!refMap.has(lang)) {
        throw new Error('invalid_ai_shape');
      }
    }

    const refs = Object.fromEntries(refMap.entries()) as Partial<Record<AllowedLang, string>>;

    out.push({
      title,
      statement,
      input_spec: typeof row.input_spec === 'string' ? row.input_spec : '',
      output_spec: typeof row.output_spec === 'string' ? row.output_spec : '',
      constraints: typeof row.constraints === 'string' ? row.constraints : '',
      difficulty: difficulty as 'easy' | 'medium' | 'hard',
      co_code: coCode,
      visible_tests,
      hidden_tests,
      references: refs,
    });
  }

  return out;
}

export function validateSingleBank(raw: unknown): DraftBankItem[] {
  // Accept array with extra items; we'll pick 15 of each level.
  const arr = Array.isArray(raw) ? raw : null;
  if (!arr || arr.length < 15) {
    throw new Error('invalid_ai_shape');
  }

  const easy: DraftBankItem[] = [];
  const medium: DraftBankItem[] = [];
  const hard: DraftBankItem[] = [];

  for (const entry of arr) {
    if (!entry || typeof entry !== 'object') continue;
    const row = entry as Record<string, unknown>;
    const level = typeof row.level === 'string' ? row.level.trim().toLowerCase() : '';
    const stem = typeof row.stem === 'string' ? row.stem.trim() : '';
    const rawOpts = Array.isArray(row.options) ? row.options : [];
    const options = rawOpts
      .filter((o): o is string => typeof o === 'string')
      .map((o) => o.trim())
      .filter(Boolean);
    const answer = Number(row.answer);

    if (
      (level !== 'easy' && level !== 'medium' && level !== 'hard') ||
      stem.length < 5 ||
      options.length < 2 ||
      options.length > 6 ||
      !Number.isInteger(answer) ||
      answer < 0 ||
      answer >= options.length
    ) {
      continue; // skip malformed items rather than throwing
    }

    const item: DraftBankItem = { level, stem, options, answer };
    if (level === 'easy') easy.push(item);
    else if (level === 'medium') medium.push(item);
    else hard.push(item);
  }

  // Need at least 15 of each level
  if (easy.length < 15 || medium.length < 15 || hard.length < 15) {
    throw new Error('bank_incomplete');
  }

  // Slice exactly 15 of each level
  return [
    ...easy.slice(0, 15),
    ...medium.slice(0, 15),
    ...hard.slice(0, 15),
  ];
}

export function validateBankDraft(raw: unknown): BankPairDraft {
  if (!raw || typeof raw !== 'object') {
    throw new Error('invalid_ai_shape');
  }
  const obj = raw as Record<string, unknown>;
  const pre = validateSingleBank(obj.pre);
  const post = validateSingleBank(obj.post);

  // Only flag near-identical stems (copy-paste), not topic-similar ones.
  // tokenSimilarity is Jaccard on word tokens; 0.95+ means almost identical text.
  for (const p of pre) {
    for (const q of post) {
      if (tokenSimilarity(p.stem, q.stem) >= 0.95) {
        throw new Error('bank_overlap');
      }
    }
  }

  return { pre, post };
}

export function validateClassTaskDraft(raw: unknown): ClassTaskDraft {
  if (!raw || typeof raw !== 'object') {
    throw new Error('invalid_ai_shape');
  }
  const obj = raw as Record<string, unknown>;
  const title = typeof obj.title === 'string' ? obj.title.trim() : '';
  const body = typeof obj.body === 'string' ? obj.body.trim() : '';
  if (title.length < 3 || body.length < 5) {
    throw new Error('invalid_ai_shape');
  }

  const rawPayload =
    obj.payload && typeof obj.payload === 'object'
      ? (obj.payload as Record<string, unknown>)
      : {};
  const payload: ClassTaskDraft['payload'] = {};
  if (typeof rawPayload.code === 'string' && rawPayload.code.trim().length > 0) {
    payload.code = rawPayload.code;
  }
  if (Array.isArray(rawPayload.options)) {
    const opts = rawPayload.options
      .filter((o): o is string => typeof o === 'string')
      .map((o) => o.trim())
      .filter(Boolean)
      .slice(0, 6);
    if (opts.length > 0) payload.options = opts;
  }

  const rawKey =
    obj.answer_key && typeof obj.answer_key === 'object'
      ? (obj.answer_key as Record<string, unknown>)
      : {};
  const answer_key: ClassTaskDraft['answer_key'] = {};
  if (typeof rawKey.expected === 'string') {
    answer_key.expected = rawKey.expected.trim();
  }
  if (Array.isArray(rawKey.accept)) {
    answer_key.accept = rawKey.accept
      .filter((a): a is string => typeof a === 'string')
      .map((a) => a.trim())
      .filter(Boolean);
  }

  return { title, body, payload, answer_key };
}

export function validateAnnouncementDraft(raw: unknown): AnnouncementDraft {
  if (!raw || typeof raw !== 'object') {
    throw new Error('invalid_ai_shape');
  }
  const obj = raw as Record<string, unknown>;
  const title = typeof obj.title === 'string' ? obj.title.trim() : '';
  const body = typeof obj.body === 'string' ? obj.body.trim() : '';
  if (title.length < 3 || body.length < 10) {
    throw new Error('invalid_ai_shape');
  }
  return { title, body };
}

export function validateReportNarrativeDraft(raw: unknown): ReportNarrativeDraft {
  if (!raw || typeof raw !== 'object') {
    throw new Error('invalid_ai_shape');
  }
  const obj = raw as Record<string, unknown>;
  const internal_summary =
    typeof obj.internal_summary === 'string' ? obj.internal_summary.trim() : '';
  const overall_summary =
    typeof obj.overall_summary === 'string' ? obj.overall_summary.trim() : '';
  const bos_suggestions =
    typeof obj.bos_suggestions === 'string' ? obj.bos_suggestions.trim() : '';
  if (!internal_summary || !bos_suggestions) {
    throw new Error('invalid_ai_shape');
  }
  return { internal_summary, overall_summary, bos_suggestions };
}

export interface FeedbackQuestionDraft {
  id: string;
  category: 'engagement' | 'support' | 'co_specific';
  prompt: string;
}

export function validateFeedbackLoopDraft(raw: unknown): FeedbackQuestionDraft[] {
  if (!raw || typeof raw !== 'object') {
    throw new Error('invalid_ai_shape');
  }
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.questions) || obj.questions.length < 15) {
    throw new Error('invalid_ai_shape');
  }
  const out: FeedbackQuestionDraft[] = [];
  for (const [i, item] of obj.questions.slice(0, 15).entries()) {
    if (!item || typeof item !== 'object') throw new Error('invalid_ai_shape');
    const row = item as Record<string, unknown>;
    const cat = row.category;
    const prompt = typeof row.prompt === 'string' ? row.prompt.trim() : '';
    if (
      (cat !== 'engagement' && cat !== 'support' && cat !== 'co_specific') ||
      prompt.length < 8
    ) {
      throw new Error('invalid_ai_shape');
    }
    out.push({
      id: typeof row.id === 'string' && row.id.trim() ? row.id.trim() : `q_${i + 1}`,
      category: cat,
      prompt,
    });
  }
  return out;
}

export interface InstantBucketQuestionDraft {
  title: string;
  statement: string;
  input_spec: string;
  output_spec: string;
  constraints: string;
  sample_input: string;
  sample_output: string;
  difficulty: 'easy' | 'medium' | 'hard';
  visible_tests: { input: string; expected: string }[];
  hidden_tests: { input: string; expected: string }[];
  references?: Record<string, string>;
}

export function validateInstantBucketDraft(
  raw: unknown,
  bucketSize: number,
  visibleCount: number,
  hiddenCount: number,
  fallbackDifficulty: 'easy' | 'medium' | 'hard',
): InstantBucketQuestionDraft[] {
  if (!raw || typeof raw !== 'object') {
    throw new Error('invalid_ai_shape');
  }
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.questions) || obj.questions.length < bucketSize) {
    throw new Error('invalid_ai_shape');
  }

  const out: InstantBucketQuestionDraft[] = [];
  for (const item of obj.questions.slice(0, bucketSize)) {
    if (!item || typeof item !== 'object') throw new Error('invalid_ai_shape');
    const row = item as Record<string, unknown>;
    const title = typeof row.title === 'string' ? row.title.trim() : '';
    const statement = typeof row.statement === 'string' ? row.statement.trim() : '';
    const input_spec = typeof row.input_spec === 'string' ? row.input_spec.trim() : '';
    const output_spec = typeof row.output_spec === 'string' ? row.output_spec.trim() : '';
    const constraints = typeof row.constraints === 'string' ? row.constraints.trim() : '';
    const rawDiff = typeof row.difficulty === 'string' ? row.difficulty.trim().toLowerCase() : fallbackDifficulty;
    const difficulty: 'easy' | 'medium' | 'hard' =
      rawDiff === 'easy' || rawDiff === 'medium' || rawDiff === 'hard' ? rawDiff : fallbackDifficulty;

    const visible_tests = parseTests(row.visible_tests, Math.max(1, visibleCount));
    const hidden_tests = parseTests(row.hidden_tests, Math.max(1, hiddenCount));

    const sample_input =
      typeof row.sample_input === 'string' && row.sample_input.trim()
        ? row.sample_input
        : visible_tests[0]!.input;
    const sample_output =
      typeof row.sample_output === 'string' && row.sample_output.trim()
        ? row.sample_output
        : visible_tests[0]!.expected;

    if (title.length < 3 || statement.length < 15) {
      throw new Error('invalid_ai_shape');
    }

    const references: Record<string, string> = {};
    if (row.references && typeof row.references === 'object') {
      for (const [k, v] of Object.entries(row.references as Record<string, unknown>)) {
        if (typeof v === 'string' && v.trim()) {
          references[k.trim().toLowerCase()] = v;
        }
      }
    }

    out.push({
      title,
      statement,
      input_spec,
      output_spec,
      constraints,
      sample_input,
      sample_output,
      difficulty,
      visible_tests,
      hidden_tests,
      references,
    });
  }

  return out;
}

export interface CoursePlanReviewDraft {
  verdict: 'approve' | 'revise';
  summary: string;
  strengths: string[];
  gaps: string[];
  suggested_remark: string;
}

export function validateCoursePlanReviewDraft(raw: unknown): CoursePlanReviewDraft {
  if (!raw || typeof raw !== 'object') {
    throw new Error('invalid_ai_shape');
  }
  const obj = raw as Record<string, unknown>;
  const verdict = obj.verdict === 'revise' ? 'revise' : 'approve';
  const summary = typeof obj.summary === 'string' ? obj.summary.trim() : '';
  const strengths = Array.isArray(obj.strengths)
    ? obj.strengths.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).map((s) => s.trim())
    : [];
  const gaps = Array.isArray(obj.gaps)
    ? obj.gaps.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).map((s) => s.trim())
    : [];
  const suggested_remark = typeof obj.suggested_remark === 'string' ? obj.suggested_remark.trim() : '';
  if (!summary) {
    throw new Error('invalid_ai_shape');
  }
  return { verdict, summary, strengths, gaps, suggested_remark };
}
