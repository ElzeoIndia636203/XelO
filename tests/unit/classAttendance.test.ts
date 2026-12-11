import { describe, expect, it } from 'vitest';
import {
  buildOverallAttendanceRegister,
  buildOverallRegisterTableData,
  computeClassAttendanceRow,
  computeLivenessPct,
  detectLowAttendanceStudents,
  formatDurationSeconds,
  isLivenessPassing,
  resolveEffectiveAttendance,
  suggestAttendanceFromLiveness,
  summarizeClassAttendance,
} from '../../src/lib/logic/classAttendance';

describe('classAttendance logic', () => {
  it('computes liveness percentage cleanly and handles zero/negative/overflow bounds', () => {
    expect(computeLivenessPct(0, 3000)).toBe(0);
    expect(computeLivenessPct(1500, 3000)).toBe(50);
    expect(computeLivenessPct(2400, 3000)).toBe(80);
    expect(computeLivenessPct(2403, 3000)).toBe(80.1);
    expect(computeLivenessPct(5000, 3000)).toBe(100);
    expect(computeLivenessPct(100, 0)).toBe(0);
    expect(computeLivenessPct(-20, 3000)).toBe(0);
  });

  it('enforces strictly > 80% liveness threshold for automatic present status', () => {
    // 2400 / 3000 = exactly 80.0% -> must NOT pass (>80 required)
    expect(isLivenessPassing(2400, 3000)).toBe(false);
    expect(suggestAttendanceFromLiveness(2400, 3000)).toBe('absent');

    // 2401 / 3000 = 80.033% -> strictly > 80 -> present
    expect(isLivenessPassing(2401, 3000)).toBe(true);
    expect(suggestAttendanceFromLiveness(2401, 3000)).toBe('present');

    // Zero duration cannot pass
    expect(isLivenessPassing(600, 0)).toBe(false);
  });

  it('applies manual attendance overrides at end of class without losing auto suggestion', () => {
    expect(resolveEffectiveAttendance({ autoState: 'absent', manualOverrideState: null })).toEqual({
      finalState: 'absent',
      isOverridden: false,
    });

    expect(resolveEffectiveAttendance({ autoState: 'absent', manualOverrideState: 'present' })).toEqual({
      finalState: 'present',
      isOverridden: true,
    });

    expect(resolveEffectiveAttendance({ autoState: 'present', manualOverrideState: 'present' })).toEqual({
      finalState: 'present',
      isOverridden: false,
    });

    const row = computeClassAttendanceRow({
      studentId: 's1',
      fullName: 'Pratik Thorat',
      rollNo: '2126PMIM1039',
      email: 'pratik@sanjivani.edu.in',
      activeSeconds: 2100, // 70%
      classDurationSeconds: 3000,
      manualOverrideState: 'late',
      manualOverrideReason: 'Joined after network drop',
      confirmedState: null,
    });

    expect(row.livenessPct).toBe(70);
    expect(row.autoState).toBe('absent');
    expect(row.finalState).toBe('late');
    expect(row.isOverridden).toBe(true);
    expect(row.manualOverrideReason).toBe('Joined after network drop');
  });

  it('summarizes empty and mixed rosters accurately', () => {
    expect(summarizeClassAttendance([])).toEqual({
      totalStudents: 0,
      autoPresentCount: 0,
      autoAbsentCount: 0,
      overriddenCount: 0,
      finalPresentCount: 0,
      finalLateCount: 0,
      finalAbsentCount: 0,
      confirmedCount: 0,
      averageLivenessPct: 0,
    });

    const rows = [
      computeClassAttendanceRow({
        studentId: '1',
        fullName: 'A',
        rollNo: '01',
        email: 'a@sanjivani.edu.in',
        activeSeconds: 2700, // 90% -> auto present
        classDurationSeconds: 3000,
        confirmedState: 'present',
      }),
      computeClassAttendanceRow({
        studentId: '2',
        fullName: 'B',
        rollNo: '02',
        email: 'b@sanjivani.edu.in',
        activeSeconds: 2400, // 80.0% -> auto absent, overridden to present
        classDurationSeconds: 3000,
        manualOverrideState: 'present',
      }),
      computeClassAttendanceRow({
        studentId: '3',
        fullName: 'C',
        rollNo: '03',
        email: 'c@sanjivani.edu.in',
        activeSeconds: 600, // 20% -> auto absent
        classDurationSeconds: 3000,
      }),
    ];

    const summary = summarizeClassAttendance(rows);
    expect(summary.totalStudents).toBe(3);
    expect(summary.autoPresentCount).toBe(1);
    expect(summary.autoAbsentCount).toBe(2);
    expect(summary.overriddenCount).toBe(1);
    expect(summary.finalPresentCount).toBe(2);
    expect(summary.finalAbsentCount).toBe(1);
    expect(summary.confirmedCount).toBe(1);
    expect(summary.averageLivenessPct).toBe(63.3);
  });

  it('flags cumulative < 75% students for Assist prompt and ignores unrecorded students', () => {
    const flagged = detectLowAttendanceStudents([
      {
        studentId: 's1',
        fullName: 'Safe Student',
        rollNo: '01',
        email: 'safe@sanjivani.edu.in',
        recordedStates: ['present', 'present', 'present', 'absent'], // 75% exact -> OK
      },
      {
        studentId: 's2',
        fullName: 'Critical Student',
        rollNo: '02',
        email: 'crit@sanjivani.edu.in',
        recordedStates: ['present', 'absent', 'absent', 'absent'], // 25% -> needs (3*4 - 4*1)=8 consecutive
      },
      {
        studentId: 's3',
        fullName: 'Borderline Student',
        rollNo: '03',
        email: 'border@sanjivani.edu.in',
        recordedStates: ['present', 'late', 'absent'], // 67% (<75) -> needs (3*3 - 4*2)=1
      },
      {
        studentId: 's4',
        fullName: 'Fresh Student',
        rollNo: '04',
        email: 'fresh@sanjivani.edu.in',
        recordedStates: [], // 0 recorded sessions -> should not false-alarm
      },
    ]);

    expect(flagged).toHaveLength(2);
    expect(flagged[0]!.studentId).toBe('s2');
    expect(flagged[0]!.attendancePct).toBe(25);
    expect(flagged[0]!.sessionsNeededFor75).toBe(8);
    expect(flagged[1]!.studentId).toBe('s3');
    expect(flagged[1]!.attendancePct).toBe(67);
    expect(flagged[1]!.sessionsNeededFor75).toBe(1);
  });

  it('formats durations cleanly', () => {
    expect(formatDurationSeconds(0)).toBe('0m 00s');
    expect(formatDurationSeconds(125)).toBe('2m 05s');
    expect(formatDurationSeconds(3665)).toBe('1h 01m');
  });

  it('builds a dynamic conventional attendance register aligned to approved batches and sessions', () => {
    const batches = [
      { id: 'b1', name: 'Batch A', class_code: 'AAA' },
      { id: 'b2', name: 'Batch B', class_code: 'BBB' },
    ];
    const sessions = [
      { id: 's2', n: 2, topic: 'Loops', scheduled_date: '2026-12-09', status: 'active' as const },
      { id: 's1', n: 1, topic: 'I/O', scheduled_date: '2026-12-02', status: 'conducted' as const },
      { id: 's3', n: 3, topic: 'Arrays', scheduled_date: '2026-12-16', status: 'none' as const },
    ];
    const profiles = [
      { id: 'u2', full_name: 'Pratik Thorat', roll_no: '2126PMIM1039', email: 'pratik@sanjivani.edu.in' },
      { id: 'u1', full_name: 'Gowtham Manivel', roll_no: '101', email: 'gowtham@sanjivani.edu.in' },
      { id: 'u3', full_name: 'Asha Kale', roll_no: '201', email: 'asha@sanjivani.edu.in' },
    ];
    const enrollments = [
      { student_id: 'u2', batch_id: 'b1' },
      { student_id: 'u1', batch_id: 'b1' },
      { student_id: 'u3', batch_id: 'b2' },
    ];
    const sessionRuns = [
      { id: 'r1', session_id: 's1', batch_id: 'b1', attendance_done: true },
      { id: 'r2', session_id: 's2', batch_id: 'b1', attendance_done: true },
      { id: 'r3', session_id: 's1', batch_id: 'b2', attendance_done: true },
    ];
    const attendance = [
      { session_run_id: 'r1', student_id: 'u1', state: 'present' as const },
      { session_run_id: 'r1', student_id: 'u2', state: 'late' as const },
      { session_run_id: 'r2', student_id: 'u1', state: 'absent' as const },
      { session_run_id: 'r2', student_id: 'u2', state: 'present' as const },
      { session_run_id: 'r3', student_id: 'u3', state: 'absent' as const },
    ];

    const fullRegister = buildOverallAttendanceRegister({
      batches,
      sessions,
      enrollments,
      profiles,
      sessionRuns,
      attendance,
      minThresholdPct: 75,
    });

    // Sorted sessions S1, S2, S3
    expect(fullRegister.sessions.map((s) => s.n)).toEqual([1, 2, 3]);
    expect(fullRegister.totalStudents).toBe(3);
    expect(fullRegister.conductedSessionsCount).toBe(2);
    expect(fullRegister.belowThresholdCount).toBe(2); // u1 at 50%, u3 at 0%

    // Ordered naturally by roll number (101, 201, 2126PMIM1039)
    expect(fullRegister.rows.map((r) => r.rollNo)).toEqual(['101', '201', '2126PMIM1039']);
    const u1 = fullRegister.rows[0]!;
    expect(u1.cells.map((c) => c.mark)).toEqual(['P', 'A', '—']);
    expect(u1.attendedCount).toBe(1);
    expect(u1.conductedCount).toBe(2);
    expect(u1.attendancePct).toBe(50);
    expect(u1.belowThreshold).toBe(true);

    const u2 = fullRegister.rows[2]!;
    expect(u2.cells.map((c) => c.mark)).toEqual(['L', 'P', '—']);
    expect(u2.attendedCount).toBe(2);
    expect(u2.conductedCount).toBe(2);
    expect(u2.attendancePct).toBe(100);
    expect(u2.belowThreshold).toBe(false);

    // Filter to Batch A only
    const batchAReg = buildOverallAttendanceRegister({
      batches,
      sessions,
      enrollments,
      profiles,
      sessionRuns,
      attendance,
      batchFilterId: 'b1',
    });
    expect(batchAReg.totalStudents).toBe(2);
    expect(batchAReg.sessions[0]!.presentCount).toBe(1);
    expect(batchAReg.sessions[0]!.lateCount).toBe(1);
    expect(batchAReg.sessions[0]!.markedCount).toBe(2);

    const csv = buildOverallRegisterTableData(batchAReg);
    expect(csv.headers).toContain('S1 (2026-12-02)');
    expect(csv.headers).toContain('Attendance %');
    expect(csv.rows).toHaveLength(3); // 2 students + 1 summary row
    expect(csv.rows[2]![1]).toBe('TOTAL PRESENT');
  });
});
