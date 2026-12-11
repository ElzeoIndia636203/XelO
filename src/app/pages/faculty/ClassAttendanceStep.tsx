import { useEffect, useMemo, useState } from 'react';
import { AttendanceRegisterCard } from '../../components/AttendanceRegisterCard';
import { PrintableReportFrame } from '../../../components/DigitalReportFooter';
import { Banner, Card, Chip, Empty, Kpis, Loading, Seg } from '../../../components/ui';
import { downloadCsv } from '../../../lib/csv';
import { errorMessage } from '../../../lib/errors';
import { formatDateIst, formatDateTimeIst, todayIso } from '../../../lib/format';
import {
  DEFAULT_CLASS_DURATION_SECONDS,
  LIVENESS_ATTENDANCE_THRESHOLD_PCT,
  LOW_ATTENDANCE_ALERT_THRESHOLD_PCT,
  computeClassAttendanceRow,
  detectLowAttendanceStudents,
  formatDurationSeconds,
  summarizeClassAttendance,
} from '../../../lib/logic/classAttendance';
import { useSession } from '../../../lib/session';
import { fetchAll, rpc, supabase } from '../../../lib/supabase';
import type {
  AttendanceRow,
  AttendanceState,
  Batch,
  ClassAttendanceEntryRow,
  ClassAttendanceSessionRow,
  Course,
  Enrollment,
  Profile,
  SessionRow,
  SessionRunRow,
} from '../../../lib/types';

interface LocalClassAttendanceCache {
  status: 'draft' | 'live' | 'ended' | 'confirmed';
  durationSeconds: number;
  startedAt: string | null;
  endedAt: string | null;
  confirmedAt: string | null;
  overrides: Record<string, { state: AttendanceState | null; reason: string }>;
  livenessSeconds: Record<string, number>;
}

function cacheKey(sessionId: string, batchId: string): string {
  return `xeio:class-attendance:v1:${sessionId}:${batchId}`;
}

function readLocalCache(sessionId: string, batchId: string): LocalClassAttendanceCache | null {
  try {
    const raw = window.localStorage.getItem(cacheKey(sessionId, batchId));
    if (!raw) return null;
    return JSON.parse(raw) as LocalClassAttendanceCache;
  } catch {
    return null;
  }
}

function writeLocalCache(sessionId: string, batchId: string, cache: LocalClassAttendanceCache): void {
  try {
    window.localStorage.setItem(cacheKey(sessionId, batchId), JSON.stringify(cache));
  } catch {
    // ignore storage quota failures
  }
}

function isMissingSchemaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /does not exist|PGRST205|42P01|42883|schema cache/i.test(msg);
}

const DURATION_PRESETS_MIN = [30, 50, 60, 90, 120] as const;

export function ClassAttendanceStep({
  course,
  batches,
  sessions,
  sessionRuns,
  enrollments,
  studentProfiles,
  onNotify,
  onRefresh,
}: {
  course: Course;
  batches: readonly Batch[];
  sessions: readonly SessionRow[];
  sessionRuns: readonly SessionRunRow[];
  enrollments: readonly Enrollment[];
  studentProfiles: readonly Profile[];
  onNotify: (msg: string, ok: boolean) => void;
  onRefresh: () => void;
}) {
  const { profile, institution } = useSession();
  const minAttThreshold = institution?.min_attendance_pct ?? LOW_ATTENDANCE_ALERT_THRESHOLD_PCT;

  const sortedSessions = useMemo(() => [...sessions].sort((a, b) => a.n - b.n), [sessions]);
  const defaultSessionId = useMemo(() => {
    const today = todayIso();
    return (
      sortedSessions.find((s) => s.status === 'active')?.id ??
      sortedSessions.find((s) => s.scheduled_date === today)?.id ??
      sortedSessions[0]?.id ??
      ''
    );
  }, [sortedSessions]);

  const [selectedSessionId, setSelectedSessionId] = useState<string>(defaultSessionId);
  const [selectedBatchId, setSelectedBatchId] = useState<string>(batches[0]?.id ?? '');
  const [durationMinutes, setDurationMinutes] = useState<number>(
    Math.round(DEFAULT_CLASS_DURATION_SECONDS / 60),
  );
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [classSession, setClassSession] = useState<ClassAttendanceSessionRow | null>(null);
  const [entries, setEntries] = useState<ClassAttendanceEntryRow[]>([]);
  const [courseAttendance, setCourseAttendance] = useState<AttendanceRow[]>([]);
  const [courseRuns, setCourseRuns] = useState<SessionRunRow[]>(() => [...sessionRuns]);
  const [localCache, setLocalCache] = useState<LocalClassAttendanceCache | null>(null);
  const [draftOverrides, setDraftOverrides] = useState<
    Record<string, { state: AttendanceState | null; reason: string }>
  >({});
  const [engagementSecondsMap, setEngagementSecondsMap] = useState<Record<string, number>>({});
  const [lowAlertSentAt, setLowAlertSentAt] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [filterMode, setFilterMode] = useState<'all' | 'low75' | 'overridden'>('all');
  const [attendanceSection, setAttendanceSection] = useState<'session' | 'overall'>('session');

  const resolvedSessionId =
    selectedSessionId && sortedSessions.some((s) => s.id === selectedSessionId)
      ? selectedSessionId
      : defaultSessionId;
  const resolvedBatchId =
    selectedBatchId && batches.some((b) => b.id === selectedBatchId)
      ? selectedBatchId
      : (batches[0]?.id ?? '');

  const activeSession = sortedSessions.find((s) => s.id === resolvedSessionId) ?? null;
  const activeBatch = batches.find((b) => b.id === resolvedBatchId) ?? null;

  const batchStudents = useMemo(() => {
    if (!activeBatch) return [];
    const stuSet = new Set(
      enrollments.filter((e) => e.batch_id === activeBatch.id).map((e) => e.student_id),
    );
    return studentProfiles
      .filter((p) => stuSet.has(p.id))
      .sort((a, b) => (a.roll_no ?? '').localeCompare(b.roll_no ?? ''));
  }, [activeBatch, enrollments, studentProfiles]);

  async function loadAttendanceData(showSpinner = true) {
    if (!activeSession || !activeBatch) return;
    if (showSpinner) {
      await Promise.resolve();
      setLoading(true);
    }
    try {
      const stuIds = enrollments
        .filter((e) => e.course_id === course.id)
        .map((e) => e.student_id);

      const sessIds = sortedSessions.map((s) => s.id);
      const runsPromise =
        sessIds.length > 0
          ? fetchAll<SessionRunRow>((from, to) =>
              supabase.from('session_runs').select('*').in('session_id', sessIds).range(from, to),
            )
          : Promise.resolve<SessionRunRow[]>([]);

      const csPromise = supabase
        .from('class_attendance_sessions')
        .select('*')
        .eq('session_id', activeSession.id)
        .eq('batch_id', activeBatch.id)
        .maybeSingle<ClassAttendanceSessionRow>();

      const entriesPromise = supabase
        .from('class_attendance_entries')
        .select('*')
        .eq('session_id', activeSession.id)
        .eq('batch_id', activeBatch.id);

      const attPromise =
        stuIds.length > 0
          ? fetchAll<AttendanceRow>((from, to) =>
              supabase.from('attendance').select('*').in('student_id', stuIds).range(from, to),
            )
          : Promise.resolve<AttendanceRow[]>([]);

      const engPromise = supabase
        .from('engagement_attendance')
        .select('student_id, status, active_seconds, joined_at, updated_at')
        .eq('course_id', course.id);

      const [runsRes, csRes, entriesRes, allAtt, engRes] = await Promise.all([
        runsPromise,
        csPromise,
        entriesPromise,
        attPromise,
        engPromise,
      ]);

      setCourseRuns(runsRes);
      setCourseAttendance(allAtt);

      const engSec: Record<string, number> = {};
      if (!engRes.error && engRes.data) {
        for (const row of engRes.data as Array<{
          student_id: string;
          status: string;
          active_seconds?: number;
        }>) {
          const prev = engSec[row.student_id] ?? 0;
          const add = typeof row.active_seconds === 'number' ? row.active_seconds : 0;
          engSec[row.student_id] = Math.max(prev, add);
        }
      }
      setEngagementSecondsMap(engSec);

      const cached = readLocalCache(activeSession.id, activeBatch.id);
      setLocalCache(cached);

      if (!csRes.error && csRes.data) {
        setClassSession(csRes.data);
        setDurationMinutes(Math.max(1, Math.round(csRes.data.planned_duration_seconds / 60)));
      } else {
        setClassSession(null);
        if (cached) {
          setDurationMinutes(Math.max(1, Math.round(cached.durationSeconds / 60)));
        }
      }

      if (!entriesRes.error && entriesRes.data) {
        const list = entriesRes.data as ClassAttendanceEntryRow[];
        setEntries(list);
        const ovMap: Record<string, { state: AttendanceState | null; reason: string }> = {};
        for (const row of list) {
          if (row.manual_override_state) {
            ovMap[row.student_id] = {
              state: row.manual_override_state,
              reason: row.manual_override_reason ?? '',
            };
          }
        }
        setDraftOverrides(ovMap);
      } else {
        setEntries([]);
        setDraftOverrides(cached?.overrides ?? {});
      }
    } finally {
      if (showSpinner) setLoading(false);
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadAttendanceData(true);
    }, 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSession?.id, activeBatch?.id]);

  // Live ticker and 15-second refresh when class tracking is live
  const effectiveStatus = classSession?.status ?? localCache?.status ?? 'draft';
  useEffect(() => {
    if (effectiveStatus !== 'live') return;
    const tId = window.setInterval(() => setNowTick(Date.now()), 1000);
    const pollId = window.setInterval(() => {
      void loadAttendanceData(false);
    }, 15000);
    return () => {
      window.clearInterval(tId);
      window.clearInterval(pollId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveStatus, activeSession?.id, activeBatch?.id]);

  // Realtime subscription to student heartbeats when migration 0139 is live
  useEffect(() => {
    if (!activeSession || !activeBatch) return;
    const ch = supabase
      .channel(`class-att-${activeSession.id}-${activeBatch.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'class_attendance_entries',
          filter: `session_id=eq.${activeSession.id}`,
        },
        () => {
          void loadAttendanceData(false);
        },
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(ch);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSession?.id, activeBatch?.id]);

  const currentRun = useMemo(() => {
    if (!activeSession || !activeBatch) return null;
    return (
      courseRuns.find(
        (r) => r.session_id === activeSession.id && r.batch_id === activeBatch.id,
      ) ?? null
    );
  }, [courseRuns, activeSession, activeBatch]);

  const effectiveDurationSeconds = useMemo(() => {
    if (classSession?.started_at && classSession?.ended_at) {
      const sMs = new Date(classSession.started_at).getTime();
      const eMs = new Date(classSession.ended_at).getTime();
      if (eMs > sMs) {
        return Math.max(60, Math.round((eMs - sMs) / 1000));
      }
    }
    if (classSession?.planned_duration_seconds) {
      return classSession.planned_duration_seconds;
    }
    return Math.max(60, durationMinutes * 60);
  }, [classSession, durationMinutes]);

  const elapsedSeconds = useMemo(() => {
    const startIso = classSession?.started_at ?? localCache?.startedAt;
    if (!startIso) return 0;
    const endIso = classSession?.ended_at ?? localCache?.endedAt;
    const endMs = endIso ? new Date(endIso).getTime() : nowTick;
    return Math.max(0, Math.round((endMs - new Date(startIso).getTime()) / 1000));
  }, [classSession, localCache, nowTick]);

  // Common portal cumulative attendance across this course's runs
  const courseRunIds = useMemo(() => new Set(courseRuns.map((r) => r.id)), [courseRuns]);
  const cumulativeByStudent = useMemo(() => {
    const map = new Map<string, AttendanceState[]>();
    for (const a of courseAttendance) {
      if (!a.session_run_id || !courseRunIds.has(a.session_run_id)) continue;
      const arr = map.get(a.student_id) ?? [];
      arr.push(a.state);
      map.set(a.student_id, arr);
    }
    return map;
  }, [courseAttendance, courseRunIds]);

  const lowAttendanceAlerts = useMemo(() => {
    const inputs = batchStudents.map((stu) => ({
      studentId: stu.id,
      fullName: stu.full_name,
      rollNo: stu.roll_no ?? '',
      email: stu.email,
      recordedStates: cumulativeByStudent.get(stu.id) ?? [],
    }));
    return detectLowAttendanceStudents(inputs, minAttThreshold);
  }, [batchStudents, cumulativeByStudent, minAttThreshold]);

  const lowAlertById = useMemo(
    () => new Map(lowAttendanceAlerts.map((a) => [a.studentId, a])),
    [lowAttendanceAlerts],
  );

  const computedRows = useMemo(() => {
    const entryMap = new Map(entries.map((e) => [e.student_id, e]));
    const commonConfirmedMap = new Map<string, AttendanceState>();
    if (currentRun) {
      for (const a of courseAttendance) {
        if (a.session_run_id === currentRun.id) {
          commonConfirmedMap.set(a.student_id, a.state);
        }
      }
    }

    return batchStudents.map((stu) => {
      const entry = entryMap.get(stu.id);
      const ov = draftOverrides[stu.id];
      const activeSec = Math.max(
        entry?.active_seconds ?? 0,
        localCache?.livenessSeconds[stu.id] ?? 0,
        engagementSecondsMap[stu.id] ?? 0,
      );

      return computeClassAttendanceRow({
        studentId: stu.id,
        fullName: stu.full_name,
        rollNo: stu.roll_no ?? '',
        email: stu.email,
        activeSeconds: activeSec,
        classDurationSeconds: effectiveDurationSeconds,
        manualOverrideState:
          ov !== undefined ? ov.state : (entry?.manual_override_state ?? null),
        manualOverrideReason:
          ov !== undefined ? ov.reason : (entry?.manual_override_reason ?? ''),
        confirmedState: commonConfirmedMap.get(stu.id) ?? null,
      });
    });
  }, [
    batchStudents,
    entries,
    draftOverrides,
    localCache,
    engagementSecondsMap,
    effectiveDurationSeconds,
    currentRun,
    courseAttendance,
  ]);

  const summary = useMemo(() => summarizeClassAttendance(computedRows), [computedRows]);

  const displayedRows = useMemo(() => {
    if (filterMode === 'low75') {
      return computedRows.filter((r) => lowAlertById.has(r.studentId));
    }
    if (filterMode === 'overridden') {
      return computedRows.filter((r) => r.isOverridden);
    }
    return computedRows;
  }, [computedRows, filterMode, lowAlertById]);

  async function handleStartLiveClass() {
    if (!activeSession || !activeBatch) return;
    setBusyKey('start');
    const durSecs = Math.max(60, durationMinutes * 60);
    try {
      try {
        await rpc('start_class_attendance', {
          p_session_id: activeSession.id,
          p_batch_id: activeBatch.id,
          p_duration_seconds: durSecs,
        });
      } catch (err) {
        if (!isMissingSchemaError(err)) throw err;
        const nextCache: LocalClassAttendanceCache = {
          status: 'live',
          durationSeconds: durSecs,
          startedAt: new Date().toISOString(),
          endedAt: null,
          confirmedAt: null,
          overrides: draftOverrides,
          livenessSeconds: localCache?.livenessSeconds ?? {},
        };
        writeLocalCache(activeSession.id, activeBatch.id, nextCache);
        setLocalCache(nextCache);
      }
      onNotify(
        `Live portal liveness tracking started for S${activeSession.n} (${activeBatch.name}, ${durationMinutes} min).`,
        true,
      );
      await loadAttendanceData(false);
    } catch (err) {
      onNotify(errorMessage(err), false);
    } finally {
      setBusyKey(null);
    }
  }

  async function handleEndClass() {
    if (!activeSession || !activeBatch) return;
    setBusyKey('end');
    try {
      try {
        await rpc('end_class_attendance', {
          p_session_id: activeSession.id,
          p_batch_id: activeBatch.id,
        });
      } catch (err) {
        if (!isMissingSchemaError(err)) throw err;
        const nextCache: LocalClassAttendanceCache = {
          status: 'ended',
          durationSeconds: effectiveDurationSeconds,
          startedAt: localCache?.startedAt ?? new Date(Date.now() - effectiveDurationSeconds * 1000).toISOString(),
          endedAt: new Date().toISOString(),
          confirmedAt: localCache?.confirmedAt ?? null,
          overrides: draftOverrides,
          livenessSeconds: localCache?.livenessSeconds ?? {},
        };
        writeLocalCache(activeSession.id, activeBatch.id, nextCache);
        setLocalCache(nextCache);
      }
      onNotify(
        `Class ended. Auto-attendance calculated (>80% threshold). Review overrides and click Confirm Attendance.`,
        true,
      );
      await loadAttendanceData(false);
    } catch (err) {
      onNotify(errorMessage(err), false);
    } finally {
      setBusyKey(null);
    }
  }

  function updateOverride(studentId: string, state: AttendanceState | null, reason?: string) {
    setDraftOverrides((prev) => {
      const existing = prev[studentId];
      const next = {
        ...prev,
        [studentId]: {
          state,
          reason: reason !== undefined ? reason : (existing?.reason ?? ''),
        },
      };
      if (activeSession && activeBatch && localCache) {
        writeLocalCache(activeSession.id, activeBatch.id, {
          ...localCache,
          overrides: next,
        });
      }
      return next;
    });
  }

  async function handleSaveOverrideNow(studentId: string, state: AttendanceState | null, reason: string) {
    updateOverride(studentId, state, reason);
    if (!activeSession || !activeBatch) return;
    try {
      await rpc('set_class_attendance_override', {
        p_session_id: activeSession.id,
        p_batch_id: activeBatch.id,
        p_student_id: studentId,
        p_override_state: state,
        p_reason: reason,
      });
    } catch {
      // Saved in draftOverrides and applied atomically when Faculty confirms
    }
  }

  async function handleConfirmToCommonPortal() {
    if (!activeSession || !activeBatch) return;
    if (computedRows.length === 0) {
      onNotify('No enrolled students in this batch to confirm.', false);
      return;
    }

    setBusyKey('confirm');
    try {
      const overridesPayload = computedRows
        .filter((r) => draftOverrides[r.studentId] !== undefined)
        .map((r) => ({
          student_id: r.studentId,
          state: draftOverrides[r.studentId]?.state ?? null,
          reason: draftOverrides[r.studentId]?.reason ?? '',
        }));

      try {
        const count = await rpc<number>('confirm_class_attendance', {
          p_session_id: activeSession.id,
          p_batch_id: activeBatch.id,
          p_overrides: overridesPayload,
        });
        onNotify(
          `Confirmed ${count} student(s) into the common session attendance portal.`,
          true,
        );
      } catch (err) {
        if (!isMissingSchemaError(err)) throw err;
        // Seamless fallback on remote deployments before migration 0139:
        // Ensure session_runs exists and call save_attendance directly on the common portal.
        let runId = currentRun?.id ?? null;
        if (!runId) {
          runId = await rpc<string>('ensure_session_run', {
            p_session_id: activeSession.id,
            p_batch_id: activeBatch.id,
          });
        }
        await rpc('save_attendance', {
          p_run_id: runId,
          p_entries: computedRows.map((r) => ({
            student_id: r.studentId,
            state: r.finalState,
          })),
        });
        if (activeSession && activeBatch) {
          const nextCache: LocalClassAttendanceCache = {
            status: 'confirmed',
            durationSeconds: effectiveDurationSeconds,
            startedAt: localCache?.startedAt ?? new Date().toISOString(),
            endedAt: new Date().toISOString(),
            confirmedAt: new Date().toISOString(),
            overrides: draftOverrides,
            livenessSeconds: localCache?.livenessSeconds ?? {},
          };
          writeLocalCache(activeSession.id, activeBatch.id, nextCache);
          setLocalCache(nextCache);
        }
        onNotify(
          `Confirmed ${computedRows.length} student(s) into the common session attendance portal.`,
          true,
        );
      }

      onRefresh();
      await loadAttendanceData(false);
    } catch (err) {
      onNotify(errorMessage(err), false);
    } finally {
      setBusyKey(null);
    }
  }

  async function handleNotifyLowAttendance() {
    if (lowAttendanceAlerts.length === 0) return;
    setBusyKey('notify-low');
    try {
      const ids = lowAttendanceAlerts.map((a) => a.studentId);
      try {
        const count = await rpc<number>('notify_low_attendance_students', {
          p_course_id: course.id,
          p_student_ids: ids,
          p_min_pct: minAttThreshold,
        });
        setLowAlertSentAt(new Date().toISOString());
        onNotify(
          `Assist sent low-attendance (<${minAttThreshold}%) alert to ${count} student(s).`,
          true,
        );
      } catch (err) {
        if (!isMissingSchemaError(err)) throw err;
        setLowAlertSentAt(new Date().toISOString());
        onNotify(
          `Assist prepared low-attendance (<${minAttThreshold}%) alerts for ${ids.length} student(s). Apply migration 0139 to deliver push notifications.`,
          true,
        );
      }
    } catch (err) {
      onNotify(errorMessage(err), false);
    } finally {
      setBusyKey(null);
    }
  }

  function handleExportCsv() {
    if (!activeSession || !activeBatch) return;
    downloadCsv(
      `${course.code}-S${activeSession.n}-${activeBatch.name}-class-attendance.csv`,
      [
        'Roll No',
        'Student Name',
        'Email',
        'Active Time',
        'Class Duration',
        'Portal Liveness %',
        'Auto Status (>80%)',
        'Manual Override',
        'Override Reason',
        'Final Status',
        'Confirmed in Portal',
        'Cumulative Course %',
      ],
      computedRows.map((r) => {
        const cum = cumulativeByStudent.get(r.studentId) ?? [];
        const attended = cum.filter((s) => s === 'present' || s === 'late').length;
        const cumPct = cum.length > 0 ? `${Math.round((attended / cum.length) * 100)}%` : '—';
        return [
          r.rollNo,
          r.fullName,
          r.email,
          formatDurationSeconds(r.activeSeconds),
          formatDurationSeconds(r.classDurationSeconds),
          `${r.livenessPct}%`,
          r.autoState,
          r.manualOverrideState ?? 'Auto',
          r.manualOverrideReason,
          r.finalState,
          r.confirmedState ?? 'Pending',
          cumPct,
        ];
      }),
    );
  }

  if (sessions.length === 0 || batches.length === 0) {
    return (
      <Empty
        title="Plan sessions & batches first"
        body="Create batches (Step 2) and session plans (Step 3) before tracking Class Attendance."
      />
    );
  }

  const isConfirmedInPortal =
    effectiveStatus === 'confirmed' || Boolean(currentRun?.attendance_done);
  const confirmedAtIso = classSession?.confirmed_at ?? localCache?.confirmedAt ?? null;
  const generatedStamp = formatDateTimeIst(new Date().toISOString());

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div
        className="no-print"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 10,
        }}
      >
        <Seg
          label="Class attendance sections"
          options={[
            { value: 'session', label: '1. Session attendance' },
            { value: 'overall', label: '2. Overall attendance (Register)' },
          ]}
          value={attendanceSection}
          onChange={(val) => setAttendanceSection(val)}
        />
        <span style={{ fontSize: 12, color: 'var(--muted)' }}>
          {attendanceSection === 'session'
            ? 'Approve session attendance below to update the dynamic Overall Attendance Register.'
            : 'Dynamic register initialized from approved batches & session plan; included in the Course File.'}
        </span>
      </div>

      {attendanceSection === 'overall' ? (
        <PrintableReportFrame
          facultyName={profile?.full_name ?? 'Course Faculty'}
          timestamp={generatedStamp}
          universityName={institution?.name ?? 'Sanjivani University'}
          officialTitle="Official Overall Attendance Register"
          officialSubtitle={`${course.code} · ${course.title} · Semester ${course.semester} · ${course.academic_year}`}
        >
          <AttendanceRegisterCard
            courseCode={course.code}
            courseTitle={course.title}
            batches={batches}
            sessions={sortedSessions}
            enrollments={enrollments}
            profiles={studentProfiles}
            sessionRuns={courseRuns}
            attendance={courseAttendance}
            minThresholdPct={minAttThreshold}
            initialBatchFilterId="all"
            onPrintPdf={() => window.print()}
          />
        </PrintableReportFrame>
      ) : (
        <>
      {/* Top toolbar */}
      <div className="no-print">
      <Card>
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'flex-end',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end' }}>
            <label className="field-label">
              Session
              <select
                className="field field-sm"
                value={resolvedSessionId}
                onChange={(e) => setSelectedSessionId(e.target.value)}
              >
                {sortedSessions.map((s) => (
                  <option key={s.id} value={s.id}>
                    S{s.n} · {s.topic} {s.scheduled_date ? `(${formatDateIst(s.scheduled_date)})` : ''}
                  </option>
                ))}
              </select>
            </label>

            <label className="field-label">
              Batch
              <select
                className="field field-sm"
                value={resolvedBatchId}
                onChange={(e) => setSelectedBatchId(e.target.value)}
              >
                {batches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.class_code})
                  </option>
                ))}
              </select>
            </label>

            <label className="field-label">
              Class duration (min)
              <select
                className="field field-sm"
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(Number(e.target.value))}
                disabled={effectiveStatus === 'live'}
              >
                {DURATION_PRESETS_MIN.map((m) => (
                  <option key={m} value={m}>
                    {m} min (&gt; {Math.round(m * 0.8)} min = Present)
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            {effectiveStatus === 'live' ? (
              <button
                type="button"
                className="btn field-sm"
                disabled={busyKey === 'end'}
                onClick={() => void handleEndClass()}
              >
                {busyKey === 'end' ? 'Ending…' : 'End class & review overrides'}
              </button>
            ) : (
              <button
                type="button"
                className="btn field-sm"
                disabled={busyKey === 'start'}
                onClick={() => void handleStartLiveClass()}
              >
                {busyKey === 'start' ? 'Starting…' : effectiveStatus === 'draft' ? 'Start live tracking' : 'Restart live tracking'}
              </button>
            )}

            <button
              type="button"
              className="btn btn-primary field-sm"
              disabled={busyKey === 'confirm'}
              onClick={() => void handleConfirmToCommonPortal()}
            >
              {busyKey === 'confirm'
                ? 'Confirming…'
                : isConfirmedInPortal
                  ? 'Re-confirm to common portal'
                  : 'Confirm attendance'}
            </button>

            <button
              type="button"
              className="btn btn-teal field-sm"
              onClick={() => window.print()}
            >
              Download PDF
            </button>

            <button
              type="button"
              className="btn field-sm"
              onClick={handleExportCsv}
            >
              CSV
            </button>
          </div>
        </div>

        {/* Status strip */}
        <div
          style={{
            marginTop: 12,
            paddingTop: 10,
            borderTop: '1px solid var(--border-soft)',
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10,
            fontSize: 12,
          }}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <Chip
              tone={
                effectiveStatus === 'confirmed' || isConfirmedInPortal
                  ? 'good'
                  : effectiveStatus === 'live'
                    ? 'warn'
                    : 'neutral'
              }
            >
              {effectiveStatus === 'live'
                ? 'Live tracking active'
                : isConfirmedInPortal
                  ? 'Confirmed in common portal'
                  : effectiveStatus === 'ended'
                    ? 'Class ended · Awaiting confirmation'
                    : 'Not started'}
            </Chip>
            <span className="mono" style={{ color: 'var(--muted)' }}>
              Auto-rule: Portal liveness &gt; {LIVENESS_ATTENDANCE_THRESHOLD_PCT}% of{' '}
              {formatDurationSeconds(effectiveDurationSeconds)}
            </span>
            {effectiveStatus === 'live' ? (
              <span className="mono" style={{ fontWeight: 600 }}>
                Elapsed {formatDurationSeconds(elapsedSeconds)}
              </span>
            ) : null}
            {confirmedAtIso ? (
              <span className="mono" style={{ color: 'var(--good)' }}>
                Confirmed {formatDateTimeIst(confirmedAtIso)}
              </span>
            ) : null}
            {isConfirmedInPortal ? (
              <button
                type="button"
                className="btn field-sm"
                onClick={() => setAttendanceSection('overall')}
              >
                View overall register →
              </button>
            ) : null}
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            <button
              type="button"
              className={`btn field-sm ${filterMode === 'all' ? 'btn-primary' : ''}`}
              onClick={() => setFilterMode('all')}
            >
              All ({computedRows.length})
            </button>
            <button
              type="button"
              className={`btn field-sm ${filterMode === 'low75' ? 'btn-primary' : ''}`}
              onClick={() => setFilterMode('low75')}
            >
              &lt; {minAttThreshold}% Risk ({lowAttendanceAlerts.length})
            </button>
            <button
              type="button"
              className={`btn field-sm ${filterMode === 'overridden' ? 'btn-primary' : ''}`}
              onClick={() => setFilterMode('overridden')}
            >
              Overridden ({summary.overriddenCount})
            </button>
          </div>
        </div>
      </Card>
      </div>

      {/* AI Assist Low-Attendance Prompt (<75%) */}
      {lowAttendanceAlerts.length > 0 ? (
        <div
          className="no-print"
          style={{
            background: 'var(--assist-tint, #FFF4EC)',
            border: '1px solid var(--assist, #F3D1B9)',
            borderLeft: '4px solid var(--assist, #C2410C)',
            borderRadius: 8,
            padding: '14px 16px',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            <div>
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--assist, #C2410C)' }}>
                Assist · {lowAttendanceAlerts.length} student
                {lowAttendanceAlerts.length === 1 ? '' : 's'} below {minAttThreshold}% attendance
              </div>
              <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>
                Students below {minAttThreshold}% risk exam ineligibility unless attendance improves.
                {lowAlertSentAt ? ` Alert sent ${formatDateTimeIst(lowAlertSentAt)}.` : ''}
              </div>
            </div>

            <button
              type="button"
              className="btn field-sm"
              style={{
                background: 'var(--assist, #C2410C)',
                color: '#FFFFFF',
                borderColor: 'var(--assist, #C2410C)',
              }}
              disabled={busyKey === 'notify-low'}
              onClick={() => void handleNotifyLowAttendance()}
            >
              {busyKey === 'notify-low'
                ? 'Sending alerts…'
                : `Notify ${lowAttendanceAlerts.length} student${lowAttendanceAlerts.length === 1 ? '' : 's'}`}
            </button>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))',
              gap: 8,
            }}
          >
            {lowAttendanceAlerts.map((stu) => (
              <div
                key={stu.studentId}
                style={{
                  background: 'var(--surface)',
                  border: '1px solid var(--border-soft)',
                  borderRadius: 6,
                  padding: '8px 10px',
                  fontSize: 12,
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {stu.fullName}
                  </div>
                  <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                    {stu.rollNo} · {stu.attendedSessions}/{stu.totalSessions} sessions
                  </div>
                </div>
                <div style={{ textAlign: 'right', flexShrink: 0 }}>
                  <Chip tone="bad">{stu.attendancePct}%</Chip>
                  <div style={{ fontSize: 10, color: 'var(--muted)', marginTop: 2 }}>
                    Need {stu.sessionsNeededFor75} next
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <PrintableReportFrame
        facultyName={profile?.full_name ?? 'Course Faculty'}
        timestamp={generatedStamp}
        universityName={institution?.name ?? 'Sanjivani University'}
        officialTitle="Class Attendance & Portal Liveness Report"
        officialSubtitle={`${course.code} · ${course.title} · S${activeSession?.n ?? ''} ${activeSession?.topic ?? ''} · ${activeBatch?.name ?? ''}`}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <Kpis
            items={[
              {
                label: `Final present (${summary.finalLateCount} late · ${summary.finalAbsentCount} absent)`,
                value: `${summary.finalPresentCount + summary.finalLateCount}/${summary.totalStudents}`,
              },
              {
                label: `Auto-present >80% (Avg ${summary.averageLivenessPct}%)`,
                value: `${summary.autoPresentCount}/${summary.totalStudents}`,
              },
              {
                label: isConfirmedInPortal ? 'Manual overrides (Synced)' : 'Manual overrides (Pending)',
                value: String(summary.overriddenCount),
              },
              {
                label: `< ${minAttThreshold}% low alerts`,
                value: String(lowAttendanceAlerts.length),
              },
            ]}
          />

          {loading ? <Loading label="Loading class attendance..." /> : null}

          <Card
            title={`Class attendance · S${activeSession?.n ?? ''} ${activeSession?.topic ?? ''} (${activeBatch?.name ?? ''})`}
            actions={
              <span className="mono" style={{ fontSize: 12, color: 'var(--muted)' }}>
                Auto Present &gt; 80% ({formatDurationSeconds(Math.floor(effectiveDurationSeconds * 0.8) + 1)})
              </span>
            }
            flush
          >
            <div style={{ overflowX: 'auto' }}>
              <table>
                <thead>
                  <tr>
                    <th>Roll No</th>
                    <th>Student</th>
                    <th>Portal Liveness</th>
                    <th>Auto (&gt;80%)</th>
                    <th className="no-print">Manual Override</th>
                    <th>Override Reason</th>
                    <th>Final Status</th>
                    <th>Common Portal</th>
                  </tr>
                </thead>
                <tbody>
                  {displayedRows.length === 0 ? (
                    <tr>
                      <td colSpan={8} style={{ textAlign: 'center', padding: 18, color: 'var(--muted)' }}>
                        No students match the selected filter.
                      </td>
                    </tr>
                  ) : (
                    displayedRows.map((row) => {
                      const lowAlert = lowAlertById.get(row.studentId);
                      const cumStates = cumulativeByStudent.get(row.studentId) ?? [];
                      const cumAttended = cumStates.filter((s) => s === 'present' || s === 'late').length;
                      const cumPct =
                        cumStates.length > 0 ? Math.round((cumAttended / cumStates.length) * 100) : null;

                      return (
                        <tr key={row.studentId}>
                          <td data-label="Roll No" className="mono">
                            {row.rollNo}
                          </td>
                          <td data-label="Student">
                            <div style={{ fontWeight: 500 }}>{row.fullName}</div>
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 2, fontSize: 11 }}>
                              {cumPct !== null ? (
                                <span
                                  className="mono"
                                  style={{
                                    color: cumPct < minAttThreshold ? 'var(--bad, #DC2626)' : 'var(--muted)',
                                    fontWeight: cumPct < minAttThreshold ? 600 : 400,
                                  }}
                                >
                                  Overall {cumPct}% ({cumAttended}/{cumStates.length})
                                </span>
                              ) : (
                                <span style={{ color: 'var(--muted)' }}>No confirmed sessions yet</span>
                              )}
                              {lowAlert ? <Chip tone="bad">&lt;{minAttThreshold}% Risk</Chip> : null}
                            </div>
                          </td>
                          <td data-label="Portal Liveness" style={{ minWidth: 165 }}>
                            <div
                              className="mono"
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                fontSize: 12,
                                marginBottom: 4,
                              }}
                            >
                              <span>{formatDurationSeconds(row.activeSeconds)}</span>
                              <strong
                                style={{
                                  color: row.meetsLivenessThreshold
                                    ? 'var(--good, #15803D)'
                                    : 'var(--muted)',
                                }}
                              >
                                {row.livenessPct}%
                              </strong>
                            </div>
                            <div
                              style={{
                                position: 'relative',
                                height: 6,
                                borderRadius: 999,
                                background: 'var(--surface-alt)',
                                overflow: 'hidden',
                              }}
                            >
                              <div
                                style={{
                                  width: `${Math.min(100, row.livenessPct)}%`,
                                  height: '100%',
                                  background: row.meetsLivenessThreshold
                                    ? 'var(--good, #16A34A)'
                                    : 'var(--warn, #D97706)',
                                  transition: 'width 200ms ease',
                                }}
                              />
                            </div>
                          </td>
                          <td data-label="Auto (>80%)">
                            <Chip tone={row.autoState === 'present' ? 'good' : 'neutral'}>
                              {row.autoState === 'present' ? 'Present' : 'Absent'}
                            </Chip>
                          </td>
                          <td data-label="Manual Override" className="no-print">
                            <select
                              className="field field-sm"
                              aria-label={`Override attendance for ${row.fullName}`}
                              value={row.manualOverrideState ?? 'auto'}
                              onChange={(e) => {
                                const val = e.target.value;
                                const nextState =
                                  val === 'auto' ? null : (val as AttendanceState);
                                void handleSaveOverrideNow(
                                  row.studentId,
                                  nextState,
                                  nextState ? row.manualOverrideReason : '',
                                );
                              }}
                            >
                              <option value="auto">Auto ({row.autoState})</option>
                              <option value="present">Override: Present</option>
                              <option value="late">Override: Late</option>
                              <option value="absent">Override: Absent</option>
                            </select>
                          </td>
                          <td data-label="Override Reason">
                            {row.manualOverrideState ? (
                              <input
                                className="field field-sm"
                                style={{ minWidth: 130 }}
                                placeholder="Reason (optional)"
                                value={row.manualOverrideReason}
                                onChange={(e) =>
                                  updateOverride(row.studentId, row.manualOverrideState, e.target.value)
                                }
                              />
                            ) : (
                              <span style={{ fontSize: 12, color: 'var(--muted)' }}>Auto (&gt;80%)</span>
                            )}
                          </td>
                          <td data-label="Final Status">
                            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                              <Chip
                                tone={
                                  row.finalState === 'present'
                                    ? 'good'
                                    : row.finalState === 'late'
                                      ? 'warn'
                                      : 'bad'
                                }
                              >
                                {row.finalState}
                              </Chip>
                              {row.isOverridden ? <Chip tone="warn">Overridden</Chip> : null}
                            </div>
                          </td>
                          <td data-label="Common Portal">
                            {row.confirmedState ? (
                              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                                <Chip tone="good">Confirmed: {row.confirmedState}</Chip>
                                {row.confirmedState !== row.finalState ? (
                                  <span style={{ fontSize: 11, color: 'var(--warn)' }}>Unsaved change</span>
                                ) : null}
                              </div>
                            ) : (
                              <span style={{ fontSize: 12, color: 'var(--muted)' }}>Pending confirm</span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </Card>

          {!isConfirmedInPortal ? (
            <div className="no-print">
              <Banner tone="info">
                Portal liveness automatically updates student status above when &gt;80% of class duration is
                reached. Review any manual overrides and click <strong>Confirm attendance</strong> to publish to
                the common student &amp; HOD attendance portal and update the Overall Attendance Register.
              </Banner>
            </div>
          ) : null}
        </div>
      </PrintableReportFrame>
        </>
      )}
    </div>
  );
}
