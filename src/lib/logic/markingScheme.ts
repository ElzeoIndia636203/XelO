import type { SaturdayRule } from './flows';
import type { CoInternalRubricItem, CourseMarkingScheme, CourseOutcome, FaScheduleWindow, SessionPlanSchedule } from '../types';

export const DEFAULT_MARKING_SCHEME: CourseMarkingScheme = {
  internal_marks: 50,
  co_rubric: [],
  model_marks: 10,
  lab_internals_marks: 10,
  endsem_test_marks: 20,
  endsem_viva_marks: 10,
};

export function normalizeMarkingScheme(
  raw: CourseMarkingScheme | null | undefined,
  outcomes: readonly Pick<CourseOutcome, 'id' | 'code'>[],
): CourseMarkingScheme {
  const base: CourseMarkingScheme = {
    internal_marks: raw?.internal_marks ?? 50,
    co_rubric: Array.isArray(raw?.co_rubric) ? raw.co_rubric : [],
    model_marks: raw?.model_marks ?? 10,
    lab_internals_marks: raw?.lab_internals_marks ?? 10,
    endsem_test_marks: raw?.endsem_test_marks ?? 20,
    endsem_viva_marks: raw?.endsem_viva_marks ?? 10,
  };
  if (outcomes.length === 0) return base;
  const existingMap = new Map(base.co_rubric.map((item) => [item.co_id, item]));
  const equal = buildEqualCoSplit(outcomes, base.internal_marks);
  const merged = equal.map((eq) => {
    const prev = existingMap.get(eq.co_id);
    if (!prev) return eq;
    return {
      ...eq,
      exam_name: prev.exam_name || eq.exam_name,
      marks: Number.isFinite(prev.marks) ? prev.marks : eq.marks,
    };
  });
  return { ...base, co_rubric: merged };
}

export function buildEqualCoSplit(
  outcomes: readonly Pick<CourseOutcome, 'id' | 'code'>[],
  internalMarks: number,
): CoInternalRubricItem[] {
  if (outcomes.length === 0) return [];
  const total = Math.max(0, Math.round(internalMarks));
  const base = Math.floor(total / outcomes.length);
  const rem = total - base * outcomes.length;
  return outcomes.map((co, idx) => ({
    co_id: co.id,
    co_code: co.code,
    exam_name: `FA${idx + 1} (${co.code} Internal Coding)`,
    marks: base + (idx < rem ? 1 : 0),
  }));
}

export function markingSchemeTotal(scheme: CourseMarkingScheme): number {
  return (
    scheme.internal_marks +
    scheme.model_marks +
    scheme.lab_internals_marks +
    scheme.endsem_test_marks +
    scheme.endsem_viva_marks
  );
}

export function coRubricSum(scheme: CourseMarkingScheme): number {
  return scheme.co_rubric.reduce((sum, item) => sum + (Number(item.marks) || 0), 0);
}

export function validateMarkingScheme(scheme: CourseMarkingScheme): string | null {
  if (scheme.internal_marks <= 0) return 'Internal marks must be greater than 0.';
  if (scheme.co_rubric.length > 0 && coRubricSum(scheme) !== scheme.internal_marks) {
    return `CO internal test rubric (${coRubricSum(scheme)}) must equal internal marks (${scheme.internal_marks}).`;
  }
  if (scheme.endsem_test_marks + scheme.endsem_viva_marks !== 30) {
    return 'End-semester marks must total 30 (20 test cases + 10 viva).';
  }
  return null;
}

function toUtcDate(iso: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function toIsoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function isBlockedDay(
  d: Date,
  holidaySet: ReadonlySet<string>,
  satRule: SaturdayRule,
): boolean {
  const iso = toIsoDate(d);
  const dow = d.getUTCDay();
  if (dow === 0) return true;
  if (holidaySet.has(iso)) return true;
  if (dow === 6 && satRule !== 'none') {
    const satOcc = Math.ceil(d.getUTCDate() / 7);
    if (satRule === 'all') return true;
    if (satRule === 'odd' && satOcc % 2 === 1) return true;
    if (satRule === 'even' && satOcc % 2 === 0) return true;
  }
  return false;
}

function nextInstructionalDayAfter(
  afterIso: string,
  holidaySet: ReadonlySet<string>,
  satRule: SaturdayRule,
  maxDays = 30,
): string {
  const start = toUtcDate(afterIso);
  if (!start) return afterIso;
  const cur = new Date(start.getTime());
  for (let i = 0; i < maxDays; i++) {
    cur.setUTCDate(cur.getUTCDate() + 1);
    if (!isBlockedDay(cur, holidaySet, satRule)) {
      return toIsoDate(cur);
    }
  }
  return toIsoDate(cur);
}

export function generateFaScheduleWindows(input: {
  sessionDates: readonly string[];
  outcomes: readonly Pick<CourseOutcome, 'id' | 'code'>[];
  markingScheme: CourseMarkingScheme;
  holidays: ReadonlyArray<{ day: string }>;
  saturdayRule?: SaturdayRule;
  weekdays?: readonly number[];
  reservedDate?: string | null;
  lastDay?: string | null;
  expectedEndsemDate?: string | null;
}): SessionPlanSchedule {
  const {
    sessionDates,
    outcomes,
    markingScheme,
    holidays,
    saturdayRule = 'none',
    weekdays = [],
    reservedDate,
    lastDay,
    expectedEndsemDate,
  } = input;
  if (sessionDates.length === 0 || outcomes.length === 0) {
    return { sessions_per_co: 3, fa_windows: [], model_date: reservedDate ?? '', endsem_date: expectedEndsemDate ?? '' };
  }

  const holidaySet = new Set(holidays.map((h) => h.day));
  const weekdaySet = new Set(weekdays);
  const sessionsPerCo = Math.max(1, Math.floor(sessionDates.length / outcomes.length));
  const scheme = normalizeMarkingScheme(markingScheme, outcomes);
  const faWindows: FaScheduleWindow[] = [];

  for (let i = 0; i < outcomes.length; i++) {
    const co = outcomes[i]!;
    const afterSessionNum =
      i === outcomes.length - 1
        ? sessionDates.length
        : Math.min(sessionDates.length, (i + 1) * sessionsPerCo);
    const completionIso = sessionDates[afterSessionNum - 1] ?? sessionDates[sessionDates.length - 1]!;
    const completionDate = toUtcDate(completionIso);
    if (!completionDate) continue;

    // Upcoming week after completion date: next Monday..Saturday
    const dow = completionDate.getUTCDay();
    const daysToNextMon = dow === 0 ? 1 : 8 - dow;
    const winStart = new Date(completionDate.getTime());
    winStart.setUTCDate(winStart.getUTCDate() + daysToNextMon);
    const winEnd = new Date(winStart.getTime());
    winEnd.setUTCDate(winEnd.getUTCDate() + 5);

    const allowedDates: string[] = [];
    const cur = new Date(winStart.getTime());
    while (cur <= winEnd) {
      if (!isBlockedDay(cur, holidaySet, saturdayRule)) {
        allowedDates.push(toIsoDate(cur));
      }
      cur.setUTCDate(cur.getUTCDate() + 1);
    }

    const preferredWeekdayDate = allowedDates.find((iso) => {
      const d = toUtcDate(iso);
      return d ? weekdaySet.has(d.getUTCDay()) : false;
    });
    const fallbackDate =
      preferredWeekdayDate ?? allowedDates[0] ?? nextInstructionalDayAfter(completionIso, holidaySet, saturdayRule);
    const rubricItem = scheme.co_rubric.find((c) => c.co_id === co.id);

    faWindows.push({
      fa_index: i + 1,
      fa_label: `FA${i + 1}`,
      co_id: co.id,
      co_code: co.code,
      after_session: afterSessionNum,
      window_start: toIsoDate(winStart),
      window_end: toIsoDate(winEnd),
      allowed_dates: allowedDates.length > 0 ? allowedDates : [fallbackDate],
      scheduled_date: fallbackDate,
      marks: rubricItem?.marks ?? 0,
    });
  }

  const lastAnchor = faWindows[faWindows.length - 1]?.window_end ?? sessionDates[sessionDates.length - 1]!;
  const modelDate =
    reservedDate && reservedDate >= lastAnchor
      ? reservedDate
      : reservedDate || nextInstructionalDayAfter(lastAnchor, holidaySet, saturdayRule);

  const defaultAfterModel = nextInstructionalDayAfter(modelDate, holidaySet, saturdayRule);
  let endsemDate =
    expectedEndsemDate && expectedEndsemDate > modelDate && (!lastDay || expectedEndsemDate <= lastDay)
      ? expectedEndsemDate
      : defaultAfterModel;
  if (lastDay && endsemDate > lastDay) {
    endsemDate = lastDay > modelDate ? lastDay : modelDate;
  }

  return {
    sessions_per_co: sessionsPerCo,
    fa_windows: faWindows,
    model_date: modelDate,
    endsem_date: endsemDate,
  };
}

export function scaleLabInternals(avgSessionOutOf100: number, labInternalsMax = 10): number {
  const clamped = Math.max(0, Math.min(100, avgSessionOutOf100));
  return Math.round(((clamped / 100) * labInternalsMax) * 10) / 10;
}

export interface StudentPerformanceAnalysis {
  labInternalsObtained: number;
  labInternalsMax: number;
  internalTestsObtained: number;
  internalTestsMax: number;
  modelObtained: number;
  modelMax: number;
  endsemTestObtained: number;
  endsemTestMax: number;
  endsemVivaObtained: number;
  endsemVivaMax: number;
  totalObtained: number;
  totalMax: number;
  overallPct: number;
  strongestCos: string[];
  focusCos: string[];
  strengthHighlights: string[];
}

export function computeStudentPerformanceAnalysis(input: {
  scheme: CourseMarkingScheme;
  avgSessionOutOf100: number;
  attendancePct: number;
  coScoresPct: ReadonlyArray<{ coCode: string; pct: number }>;
  endsemPct: number | null;
  endsemVivaOutOf10?: number | null;
}): StudentPerformanceAnalysis {
  const { scheme, avgSessionOutOf100, attendancePct, coScoresPct, endsemPct, endsemVivaOutOf10 } = input;
  const labInternalsObtained = scaleLabInternals(avgSessionOutOf100, scheme.lab_internals_marks);

  // Estimate per-CO internal test & model from CO scores (or scaled from session performance if FA attempts are not yet separated)
  const avgCoPct =
    coScoresPct.length > 0
      ? coScoresPct.reduce((s, c) => s + c.pct, 0) / coScoresPct.length
      : avgSessionOutOf100;

  const internalTestsObtained = Math.round(((avgCoPct / 100) * scheme.internal_marks) * 10) / 10;
  const modelObtained = Math.round(((avgCoPct / 100) * scheme.model_marks) * 10) / 10;

  const endsemTestObtained =
    endsemPct !== null
      ? Math.round(((Math.max(0, Math.min(100, endsemPct)) / 100) * scheme.endsem_test_marks) * 10) / 10
      : 0;
  const endsemVivaObtained =
    endsemVivaOutOf10 !== null && endsemVivaOutOf10 !== undefined
      ? Math.round(Math.max(0, Math.min(scheme.endsem_viva_marks, endsemVivaOutOf10)) * 10) / 10
      : endsemPct !== null
        ? Math.round(((Math.max(0, Math.min(100, endsemPct)) / 100) * scheme.endsem_viva_marks) * 10) / 10
        : 0;

  const totalMax = markingSchemeTotal(scheme);
  const totalObtained =
    Math.round(
      (labInternalsObtained +
        internalTestsObtained +
        modelObtained +
        endsemTestObtained +
        endsemVivaObtained) *
        10,
    ) / 10;
  const overallPct = totalMax > 0 ? Math.round((totalObtained / totalMax) * 1000) / 10 : 0;

  const sortedCos = [...coScoresPct].sort((a, b) => b.pct - a.pct);
  const strongestCos = sortedCos.filter((c) => c.pct >= 70).slice(0, 3).map((c) => `${c.coCode} (${Math.round(c.pct)}%)`);
  const focusCos = sortedCos.filter((c) => c.pct < 60).slice(0, 3).map((c) => `${c.coCode} (${Math.round(c.pct)}%)`);

  const strengthHighlights: string[] = [];
  if (attendancePct >= 85) strengthHighlights.push(`Consistent lab attendance (${attendancePct}%).`);
  if (strongestCos.length > 0) strengthHighlights.push(`Strong mastery in ${strongestCos.join(', ')}.`);
  if (avgSessionOutOf100 >= 75) strengthHighlights.push(`High practical execution score (${Math.round(avgSessionOutOf100)}/100 avg).`);
  if (focusCos.length > 0) strengthHighlights.push(`Recommended focus areas: ${focusCos.join(', ')}.`);
  if (strengthHighlights.length === 0) strengthHighlights.push('Steady progress across lab experiments.');

  return {
    labInternalsObtained,
    labInternalsMax: scheme.lab_internals_marks,
    internalTestsObtained,
    internalTestsMax: scheme.internal_marks,
    modelObtained,
    modelMax: scheme.model_marks,
    endsemTestObtained,
    endsemTestMax: scheme.endsem_test_marks,
    endsemVivaObtained,
    endsemVivaMax: scheme.endsem_viva_marks,
    totalObtained,
    totalMax,
    overallPct,
    strongestCos,
    focusCos,
    strengthHighlights,
  };
}
