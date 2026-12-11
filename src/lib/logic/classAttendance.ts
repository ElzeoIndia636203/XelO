import type { AttendanceState } from '../types';

export const LIVENESS_ATTENDANCE_THRESHOLD_PCT = 80;
export const LOW_ATTENDANCE_ALERT_THRESHOLD_PCT = 75;
export const DEFAULT_CLASS_DURATION_SECONDS = 50 * 60;

export interface ClassLivenessInput {
  studentId: string;
  fullName: string;
  rollNo: string;
  email: string;
  activeSeconds: number;
  classDurationSeconds: number;
  manualOverrideState?: AttendanceState | null;
  manualOverrideReason?: string | null;
  confirmedState?: AttendanceState | null;
}

export interface ComputedClassAttendanceRow {
  studentId: string;
  fullName: string;
  rollNo: string;
  email: string;
  activeSeconds: number;
  classDurationSeconds: number;
  livenessPct: number;
  meetsLivenessThreshold: boolean;
  autoState: AttendanceState;
  manualOverrideState: AttendanceState | null;
  manualOverrideReason: string;
  finalState: AttendanceState;
  isOverridden: boolean;
  confirmedState: AttendanceState | null;
}

export interface ClassAttendanceSummary {
  totalStudents: number;
  autoPresentCount: number;
  autoAbsentCount: number;
  overriddenCount: number;
  finalPresentCount: number;
  finalLateCount: number;
  finalAbsentCount: number;
  confirmedCount: number;
  averageLivenessPct: number;
}

export interface StudentCumulativeAttendanceInput {
  studentId: string;
  fullName: string;
  rollNo: string;
  email: string;
  recordedStates: readonly AttendanceState[];
}

export interface LowAttendanceAlertStudent {
  studentId: string;
  fullName: string;
  rollNo: string;
  email: string;
  attendedSessions: number;
  totalSessions: number;
  attendancePct: number;
  sessionsNeededFor75: number;
}

/** Compute clamped 0..100 portal liveness percentage to 1 decimal place. */
export function computeLivenessPct(
  activeSeconds: number,
  classDurationSeconds: number,
): number {
  if (!Number.isFinite(activeSeconds) || !Number.isFinite(classDurationSeconds)) {
    return 0;
  }
  if (activeSeconds <= 0 || classDurationSeconds <= 0) {
    return 0;
  }
  const raw = Math.min(100, Math.max(0, (activeSeconds / classDurationSeconds) * 100));
  return Math.round(raw * 10) / 10;
}

/**
 * Exact check for strictly greater than thresholdPct (default > 80%).
 * E.g. 80.0% returns false; 80.1% (or 40.01/50) returns true.
 */
export function isLivenessPassing(
  activeSeconds: number,
  classDurationSeconds: number,
  thresholdPct = LIVENESS_ATTENDANCE_THRESHOLD_PCT,
): boolean {
  if (!Number.isFinite(activeSeconds) || !Number.isFinite(classDurationSeconds)) {
    return false;
  }
  if (activeSeconds <= 0 || classDurationSeconds <= 0) {
    return false;
  }
  return activeSeconds * 100 > classDurationSeconds * thresholdPct;
}

/** Auto-suggest 'present' only when portal liveness is strictly > 80% of class duration. */
export function suggestAttendanceFromLiveness(
  activeSeconds: number,
  classDurationSeconds: number,
  thresholdPct = LIVENESS_ATTENDANCE_THRESHOLD_PCT,
): AttendanceState {
  return isLivenessPassing(activeSeconds, classDurationSeconds, thresholdPct)
    ? 'present'
    : 'absent';
}

/** Resolve final attendance combining auto >80% suggestion and optional manual override. */
export function resolveEffectiveAttendance({
  autoState,
  manualOverrideState,
}: {
  autoState: AttendanceState;
  manualOverrideState?: AttendanceState | null;
}): { finalState: AttendanceState; isOverridden: boolean } {
  if (
    manualOverrideState === 'present' ||
    manualOverrideState === 'late' ||
    manualOverrideState === 'absent'
  ) {
    return {
      finalState: manualOverrideState,
      isOverridden: manualOverrideState !== autoState,
    };
  }
  return {
    finalState: autoState,
    isOverridden: false,
  };
}

/** Compute full display & confirmation row for a student in a session class. */
export function computeClassAttendanceRow(
  input: ClassLivenessInput,
  thresholdPct = LIVENESS_ATTENDANCE_THRESHOLD_PCT,
): ComputedClassAttendanceRow {
  const safeDuration = Math.max(0, Math.round(input.classDurationSeconds));
  const safeActive = Math.max(0, Math.min(safeDuration > 0 ? safeDuration : Math.round(input.activeSeconds), Math.round(input.activeSeconds)));
  const livenessPct = computeLivenessPct(safeActive, safeDuration);
  const meetsLivenessThreshold = isLivenessPassing(safeActive, safeDuration, thresholdPct);
  const autoState: AttendanceState = meetsLivenessThreshold ? 'present' : 'absent';
  const overrideVal = input.manualOverrideState ?? null;
  const { finalState, isOverridden } = resolveEffectiveAttendance({
    autoState,
    manualOverrideState: overrideVal,
  });

  return {
    studentId: input.studentId,
    fullName: input.fullName,
    rollNo: input.rollNo,
    email: input.email,
    activeSeconds: safeActive,
    classDurationSeconds: safeDuration,
    livenessPct,
    meetsLivenessThreshold,
    autoState,
    manualOverrideState: overrideVal,
    manualOverrideReason: (input.manualOverrideReason ?? '').trim(),
    finalState,
    isOverridden,
    confirmedState: input.confirmedState ?? null,
  };
}

/** Aggregate class attendance KPIs for display and reporting. */
export function summarizeClassAttendance(
  rows: readonly ComputedClassAttendanceRow[],
): ClassAttendanceSummary {
  if (rows.length === 0) {
    return {
      totalStudents: 0,
      autoPresentCount: 0,
      autoAbsentCount: 0,
      overriddenCount: 0,
      finalPresentCount: 0,
      finalLateCount: 0,
      finalAbsentCount: 0,
      confirmedCount: 0,
      averageLivenessPct: 0,
    };
  }

  let autoPresentCount = 0;
  let overriddenCount = 0;
  let finalPresentCount = 0;
  let finalLateCount = 0;
  let finalAbsentCount = 0;
  let confirmedCount = 0;
  let pctSum = 0;

  for (const r of rows) {
    if (r.autoState === 'present') autoPresentCount += 1;
    if (r.isOverridden) overriddenCount += 1;
    if (r.finalState === 'present') finalPresentCount += 1;
    else if (r.finalState === 'late') finalLateCount += 1;
    else finalAbsentCount += 1;
    if (r.confirmedState !== null) confirmedCount += 1;
    pctSum += r.livenessPct;
  }

  return {
    totalStudents: rows.length,
    autoPresentCount,
    autoAbsentCount: rows.length - autoPresentCount,
    overriddenCount,
    finalPresentCount,
    finalLateCount,
    finalAbsentCount,
    confirmedCount,
    averageLivenessPct: Math.round((pctSum / rows.length) * 10) / 10,
  };
}

/**
 * Identify enrolled students whose cumulative course attendance is strictly below
 * minThresholdPct (default < 75%) so Assist can prompt faculty to notify them.
 * Students with 0 recorded attendance sessions yet are excluded to avoid false alarms
 * before the first class is confirmed.
 */
export function detectLowAttendanceStudents(
  students: readonly StudentCumulativeAttendanceInput[],
  minThresholdPct = LOW_ATTENDANCE_ALERT_THRESHOLD_PCT,
): LowAttendanceAlertStudent[] {
  const flagged: LowAttendanceAlertStudent[] = [];

  for (const s of students) {
    const total = s.recordedStates.length;
    if (total === 0) continue;

    const attended = s.recordedStates.filter((st) => st === 'present' || st === 'late').length;
    const pct = Math.round((attended / total) * 100);

    if (pct < minThresholdPct) {
      const targetRatio = minThresholdPct / 100;
      const denom = 1 - targetRatio;
      const rawNeeded = denom > 0 ? Math.ceil((targetRatio * total - attended) / denom) : 0;
      flagged.push({
        studentId: s.studentId,
        fullName: s.fullName,
        rollNo: s.rollNo,
        email: s.email,
        attendedSessions: attended,
        totalSessions: total,
        attendancePct: pct,
        sessionsNeededFor75: Math.max(0, rawNeeded),
      });
    }
  }

  return flagged.sort((a, b) => a.attendancePct - b.attendancePct || a.rollNo.localeCompare(b.rollNo));
}

/** Format duration seconds as human-readable mm:ss or Xh Ym. */
export function formatDurationSeconds(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}h ${String(mins).padStart(2, '0')}m`;
  }
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}
