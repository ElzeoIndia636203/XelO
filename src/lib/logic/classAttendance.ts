import type { AttendanceRow, AttendanceState, Batch, Enrollment, Profile, SessionRow, SessionRunRow } from '../types';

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

export type RegisterCellMark = 'P' | 'L' | 'A' | '—';

export interface RegisterSessionColumn {
  sessionId: string;
  n: number;
  topic: string;
  scheduledDate: string | null;
  confirmedBatches: number;
  totalBatches: number;
  presentCount: number;
  lateCount: number;
  absentCount: number;
  markedCount: number;
}

export interface RegisterSessionCell {
  sessionId: string;
  n: number;
  state: AttendanceState | null;
  mark: RegisterCellMark;
}

export interface OverallAttendanceRegisterRow {
  slNo: number;
  studentId: string;
  rollNo: string;
  fullName: string;
  email: string;
  batchId: string;
  batchName: string;
  cells: readonly RegisterSessionCell[];
  attendedCount: number;
  conductedCount: number;
  attendancePct: number | null;
  belowThreshold: boolean;
}

export interface OverallAttendanceRegister {
  sessions: readonly RegisterSessionColumn[];
  rows: readonly OverallAttendanceRegisterRow[];
  minThresholdPct: number;
  totalStudents: number;
  conductedSessionsCount: number;
  belowThresholdCount: number;
  overallMeanPct: number | null;
}

export function formatAttendanceMark(state: AttendanceState | null): RegisterCellMark {
  if (state === 'present') return 'P';
  if (state === 'late') return 'L';
  if (state === 'absent') return 'A';
  return '—';
}

/**
 * Build the dynamic conventional Overall Attendance Register aligned to approved batches
 * and planned sessions. Once a session is approved/confirmed in Session Attendance, its
 * AttendanceRow / SessionRunRow updates immediately flow into this register matrix.
 */
export function buildOverallAttendanceRegister({
  batches,
  sessions,
  enrollments,
  profiles,
  sessionRuns,
  attendance,
  batchFilterId = 'all',
  minThresholdPct = LOW_ATTENDANCE_ALERT_THRESHOLD_PCT,
}: {
  batches: readonly Pick<Batch, 'id' | 'name' | 'class_code'>[];
  sessions: readonly Pick<SessionRow, 'id' | 'n' | 'topic' | 'scheduled_date' | 'status'>[];
  enrollments: readonly Pick<Enrollment, 'student_id' | 'batch_id'>[];
  profiles: readonly Pick<Profile, 'id' | 'full_name' | 'roll_no' | 'email'>[];
  sessionRuns: readonly Pick<SessionRunRow, 'id' | 'session_id' | 'batch_id' | 'attendance_done'>[];
  attendance: readonly Pick<AttendanceRow, 'session_run_id' | 'student_id' | 'state'>[];
  batchFilterId?: string | 'all';
  minThresholdPct?: number;
}): OverallAttendanceRegister {
  const sortedSessions = [...sessions].sort((a, b) => a.n - b.n);
  const batchById = new Map(batches.map((b) => [b.id, b]));
  const profileById = new Map(profiles.map((p) => [p.id, p]));

  const relevantBatchesCount =
    batchFilterId === 'all' ? batches.length : batches.some((b) => b.id === batchFilterId) ? 1 : 0;

  // Map (sessionId::batchId) -> SessionRunRow
  const runBySessionBatch = new Map<string, Pick<SessionRunRow, 'id' | 'session_id' | 'batch_id' | 'attendance_done'>>();
  const runIdsWithAttendance = new Set<string>();
  const attByRunStudent = new Map<string, AttendanceState>();

  for (const a of attendance) {
    if (!a.session_run_id) continue;
    runIdsWithAttendance.add(a.session_run_id);
    attByRunStudent.set(`${a.session_run_id}::${a.student_id}`, a.state);
  }

  for (const run of sessionRuns) {
    const key = `${run.session_id}::${run.batch_id}`;
    const existing = runBySessionBatch.get(key);
    if (!existing || (run.attendance_done && !existing.attendance_done)) {
      runBySessionBatch.set(key, run);
    }
  }

  // Deduplicate enrolled students, filtered by batch when selected
  const studentMap = new Map<string, { studentId: string; batchId: string; batchName: string; rollNo: string; fullName: string; email: string }>();
  for (const enr of enrollments) {
    if (batchFilterId !== 'all' && enr.batch_id !== batchFilterId) continue;
    if (studentMap.has(enr.student_id)) continue;
    const prof = profileById.get(enr.student_id);
    const batch = batchById.get(enr.batch_id);
    if (!prof || !batch) continue;
    studentMap.set(enr.student_id, {
      studentId: prof.id,
      batchId: batch.id,
      batchName: batch.name,
      rollNo: (prof.roll_no ?? '').trim(),
      fullName: prof.full_name,
      email: prof.email,
    });
  }

  const orderedStudents = Array.from(studentMap.values()).sort((a, b) => {
    if (a.rollNo && b.rollNo && a.rollNo !== b.rollNo) {
      return a.rollNo.localeCompare(b.rollNo, undefined, { numeric: true, sensitivity: 'base' });
    }
    if (a.rollNo !== b.rollNo) return a.rollNo ? -1 : 1;
    return a.fullName.localeCompare(b.fullName);
  });

  // Track column aggregates aligned with sortedSessions index
  const colPresent = new Map<string, number>();
  const colLate = new Map<string, number>();
  const colAbsent = new Map<string, number>();
  const colMarked = new Map<string, number>();

  const rows: OverallAttendanceRegisterRow[] = orderedStudents.map((stu, idx) => {
    let attendedCount = 0;
    let conductedCount = 0;

    const cells: RegisterSessionCell[] = sortedSessions.map((s) => {
      const run = runBySessionBatch.get(`${s.id}::${stu.batchId}`);
      const state = run ? (attByRunStudent.get(`${run.id}::${stu.studentId}`) ?? null) : null;

      if (state === 'present' || state === 'late' || state === 'absent') {
        conductedCount += 1;
        colMarked.set(s.id, (colMarked.get(s.id) ?? 0) + 1);
        if (state === 'present') {
          attendedCount += 1;
          colPresent.set(s.id, (colPresent.get(s.id) ?? 0) + 1);
        } else if (state === 'late') {
          attendedCount += 1;
          colLate.set(s.id, (colLate.get(s.id) ?? 0) + 1);
        } else {
          colAbsent.set(s.id, (colAbsent.get(s.id) ?? 0) + 1);
        }
      }

      return {
        sessionId: s.id,
        n: s.n,
        state,
        mark: formatAttendanceMark(state),
      };
    });

    const attendancePct = conductedCount > 0 ? Math.round((attendedCount / conductedCount) * 100) : null;
    const belowThreshold = attendancePct !== null && attendancePct < minThresholdPct;

    return {
      slNo: idx + 1,
      studentId: stu.studentId,
      rollNo: stu.rollNo || '—',
      fullName: stu.fullName,
      email: stu.email,
      batchId: stu.batchId,
      batchName: stu.batchName,
      cells,
      attendedCount,
      conductedCount,
      attendancePct,
      belowThreshold,
    };
  });

  const sessionCols: RegisterSessionColumn[] = sortedSessions.map((s) => {
    const targetBatches = batchFilterId === 'all' ? batches : batches.filter((b) => b.id === batchFilterId);
    let confirmedBatches = 0;
    for (const b of targetBatches) {
      const run = runBySessionBatch.get(`${s.id}::${b.id}`);
      if (run && (run.attendance_done || runIdsWithAttendance.has(run.id))) {
        confirmedBatches += 1;
      }
    }
    return {
      sessionId: s.id,
      n: s.n,
      topic: s.topic,
      scheduledDate: s.scheduled_date,
      confirmedBatches,
      totalBatches: relevantBatchesCount,
      presentCount: colPresent.get(s.id) ?? 0,
      lateCount: colLate.get(s.id) ?? 0,
      absentCount: colAbsent.get(s.id) ?? 0,
      markedCount: colMarked.get(s.id) ?? 0,
    };
  });

  const pctRows = rows.filter((r): r is OverallAttendanceRegisterRow & { attendancePct: number } => r.attendancePct !== null);
  const overallMeanPct =
    pctRows.length > 0
      ? Math.round((pctRows.reduce((sum, r) => sum + r.attendancePct, 0) / pctRows.length) * 10) / 10
      : null;

  return {
    sessions: sessionCols,
    rows,
    minThresholdPct,
    totalStudents: rows.length,
    conductedSessionsCount: sessionCols.filter((c) => c.confirmedBatches > 0 || c.markedCount > 0).length,
    belowThresholdCount: rows.filter((r) => r.belowThreshold).length,
    overallMeanPct,
  };
}

/** Build flat table headers, student rows, and bottom total row for CSV / Excel export. */
export function buildOverallRegisterTableData(
  register: OverallAttendanceRegister,
): {
  headers: string[];
  rows: (string | number)[][];
} {
  const headers: string[] = [
    'Sl. No',
    'Roll No',
    'Student Name',
    'Batch',
    ...register.sessions.map((s) =>
      s.scheduledDate ? `S${s.n} (${s.scheduledDate})` : `S${s.n}`,
    ),
    'Attended',
    'Conducted',
    'Attendance %',
    'Status',
  ];

  const dataRows: (string | number)[][] = register.rows.map((r) => [
    r.slNo,
    r.rollNo,
    r.fullName,
    r.batchName,
    ...r.cells.map((c) => c.mark),
    r.attendedCount,
    r.conductedCount,
    r.attendancePct !== null ? `${r.attendancePct}%` : '—',
    r.attendancePct === null
      ? 'Not conducted'
      : r.belowThreshold
        ? `< ${register.minThresholdPct}% Risk`
        : 'Eligible',
  ]);

  if (register.rows.length > 0) {
    dataRows.push([
      '',
      'TOTAL PRESENT',
      `${register.totalStudents} students`,
      '',
      ...register.sessions.map((s) =>
        s.markedCount > 0 ? `${s.presentCount + s.lateCount}/${s.markedCount}` : '—',
      ),
      '',
      register.conductedSessionsCount,
      register.overallMeanPct !== null ? `${register.overallMeanPct}%` : '—',
      register.belowThresholdCount > 0
        ? `${register.belowThresholdCount} below ${register.minThresholdPct}%`
        : 'All eligible',
    ]);
  }

  return { headers, rows: dataRows };
}
