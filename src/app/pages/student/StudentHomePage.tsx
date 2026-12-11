import { useEffect, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { CalendarLinkCard } from '../../../components/CalendarLinkCard';
import { HierarchyMeetingsCard } from '../../components/HierarchyMeetingsCard';
import { InteractiveAcademicCalendar, type CalendarOverlayEvent } from '../../components/InteractiveAcademicCalendar';
import { Banner, Card, Chip, Empty, ErrorState, Modal, Skeleton } from '../../../components/ui';
import { errorMessage } from '../../../lib/errors';
import { formatDateIst, formatDateTimeIst, todayIso } from '../../../lib/format';
import { enterFullscreen } from '../../../lib/fullscreen';
import { attendancePct, internalOutOf100, sessionMarks } from '../../../lib/logic/rubric';
import {
  TIMETABLE_DAYS,
  matchApprovedTimetablesForStudent,
  timetableCellKey,
  type SectionTimetableRecord,
} from '../../../lib/logic/staffProfile';
import { readLocalSectionTimetables } from '../../components/StaffProfilePanel';
import { studentQueryKeys } from '../../../lib/queryClient';
import { useSession } from '../../../lib/session';
import { rpc, supabase } from '../../../lib/supabase';
import type {
  AttendanceState,
  BankType,
  CareerNewsItem,
  Course,
  JobApplication,
  PlacementJob,
  SessionStatus,
  StudentCvProfile,
  StudentJobAction,
} from '../../../lib/types';
import { CourseSummaryCard } from './components/CourseSummaryCard';
import { HomeDualPulse, type HomeCareerData } from './components/HomeDualPulse';
import { JoinCodeCard } from './components/JoinCodeCard';
import { TodayActionCard, type HomeEndsemItem } from './components/TodayActionCard';
import { StudentShell } from './StudentShell';

export interface StudentHomeSummary {
  enrollments: Array<{ id: string; course_id: string; batch_id: string }>;
  courses: Array<{
    id: string;
    code: string;
    title: string;
    rubric: Course['rubric'];
    semester: string;
    section: string;
    academic_year: string;
    final_status: Course['final_status'];
  }>;
  batches: Array<{ id: string; course_id: string; name: string; slot: string; room: string }>;
  sessions: Array<{
    id: string;
    course_id: string;
    n: number;
    topic: string;
    status: SessionStatus;
    scheduled_date: string | null;
  }>;
  submissions: Array<{
    question_id: string;
    mode: 'run' | 'submit';
    visible_passed: number;
    visible_total: number;
    hidden_passed: number;
    hidden_total: number;
  }>;
  attempts: Array<{
    session_id: string;
    bank: BankType;
    score: number | null;
    submitted_at: string | null;
  }>;
  attendance: Array<{ session_run_id: string; state: AttendanceState }>;
  vivas: Array<{ session_id: string; marks: number }>;
  classTasks: Array<{ id: string; course_id: string; title: string; due_at: string | null; kind: string }>;
  sessionQuestions: Array<{ session_id: string; question_id: string }>;
  sessionRuns: Array<{ id: string; session_id: string; batch_id: string; attendance_done: boolean }>;
  instantTests: Array<{
    test_id: string;
    course_id: string;
    course_code: string;
    course_title: string;
    test_code: string;
    topic: string;
    total_marks: number;
    pretest_count: number;
    viva_marks: number;
    status: string;
    active: boolean;
    scheduled_at: string | null;
    attendance_status: string;
    approval_status?: 'pending' | 'approved' | 'rejected';
    attempt_id: string | null;
    submitted_at: string | null;
    final_score: number | null;
    marks_approved: boolean;
  }>;
  classJoinRequests: Array<{
    id: string;
    course_id: string;
    course_code: string;
    course_title: string;
    batch_name: string;
    class_code: string;
    status: 'pending' | 'approved' | 'rejected';
    requested_at: string;
  }>;
}

export function StudentHomePage() {
  const { profile, institution } = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [classCode, setClassCode] = useState('');
  const [liveTestCode, setLiveTestCode] = useState('');
  const [joinTab, setJoinTab] = useState<'class' | 'test'>('class');
  const [joinOpen, setJoinOpen] = useState(false);
  const [rubricCourse, setRubricCourse] = useState<StudentHomeSummary['courses'][number] | null>(null);
  const [joinMsg, setJoinMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [busyJoin, setBusyJoin] = useState(false);
  const [busyLiveTestJoin, setBusyLiveTestJoin] = useState(false);
  const [needsRollNoForCode, setNeedsRollNoForCode] = useState<string | null>(null);
  const [rollNoInput, setRollNoInput] = useState('');
  const [launchingTestId, setLaunchingTestId] = useState<string | null>(null);

  const uid = profile?.id ?? '';
  const {
    data,
    isLoading: loading,
    error: queryError,
  } = useQuery({
    queryKey: studentQueryKeys.home(uid),
    enabled: Boolean(uid),
    queryFn: () => rpc<StudentHomeSummary>('student_home_summary'),
  });
  const error = queryError ? errorMessage(queryError) : null;
  const reload = () => {
    void queryClient.invalidateQueries({ queryKey: studentQueryKeys.all });
  };

  const batchIdsKey = (data?.enrollments ?? []).map((e) => e.batch_id).sort().join(',');
  const { data: endsemItems = [] } = useQuery<HomeEndsemItem[]>({
    queryKey: ['student', 'home-endsem', uid, batchIdsKey],
    enabled: Boolean(uid) && (data?.enrollments.length ?? 0) > 0,
    queryFn: async () => {
      try {
        const batchIds = (data?.enrollments ?? []).map((e) => e.batch_id);
        if (batchIds.length === 0) return [];
        const { data: assessRows, error: ae } = await supabase
          .from('assessments')
          .select('id, course_id, batch_id, stage, scheduled_at, room')
          .in('batch_id', batchIds)
          .in('stage', ['live', 'scheduled']);
        if (ae || !assessRows || assessRows.length === 0) return [];
        const typedAssess = assessRows as Array<{
          id: string;
          course_id: string;
          batch_id: string;
          stage: 'scheduled' | 'live';
          scheduled_at: string | null;
          room: string;
        }>;
        const { data: paperRows } = await supabase
          .from('exam_papers')
          .select('id, assessment_id, submitted_at')
          .eq('student_id', uid)
          .in('assessment_id', typedAssess.map((a) => a.id));
        const paperByAssess = new Map(
          ((paperRows ?? []) as Array<{ id: string; assessment_id: string; submitted_at: string | null }>).map((p) => [
            p.assessment_id,
            p,
          ]),
        );
        const courseMap = new Map((data?.courses ?? []).map((c) => [c.id, c]));
        return typedAssess.map((a) => {
          const co = courseMap.get(a.course_id);
          const paper = paperByAssess.get(a.id);
          return {
            assessmentId: a.id,
            courseId: a.course_id,
            courseCode: co?.code ?? 'Course',
            courseTitle: co?.title ?? 'End-sem practical',
            stage: a.stage,
            scheduledAt: a.scheduled_at,
            room: a.room ?? '',
            paperId: paper?.id ?? null,
            paperSubmitted: Boolean(paper?.submitted_at),
          };
        });
      } catch {
        return [];
      }
    },
  });

  const liveEndsem = endsemItems.find((e) => e.stage === 'live' && !e.paperSubmitted) ?? null;
  const scheduledEndsem = endsemItems.find((e) => e.stage === 'scheduled') ?? null;

  const { data: careerData, isLoading: careerLoading } = useQuery<HomeCareerData>({
    queryKey: ['student', 'home-career', uid],
    enabled: Boolean(uid),
    refetchInterval: 10 * 60 * 1000,
    queryFn: async () => {
      try {
        const [{ data: jobs }, { data: cv }, { data: actions }, { data: apps }, { data: news }, { data: enr }] =
          await Promise.all([
            supabase
              .from('placement_jobs')
              .select('*')
              .eq('active', true)
              .order('posted_at', { ascending: false })
              .limit(40),
            supabase
              .from('student_cv_profiles')
              .select('*')
              .eq('student_id', uid)
              .maybeSingle(),
            supabase.from('student_job_actions').select('*').eq('student_id', uid),
            supabase
              .from('job_applications')
              .select('*')
              .eq('student_id', uid)
              .order('applied_at', { ascending: false }),
            supabase
              .from('career_news')
              .select('*')
              .eq('active', true)
              .gte('published_at', new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString())
              .order('published_at', { ascending: false })
              .limit(6),
            supabase.from('enrollments').select('course:courses(allowed_langs)').eq('student_id', uid),
          ]);
        const langMap: Record<string, string> = {
          c: 'C',
          cpp: 'C++',
          java: 'Java',
          python: 'Python',
          rust: 'Rust',
          go: 'Go',
        };
        const verifiedSkills = Array.from(
          new Set(
            (enr ?? [])
              .flatMap((r) => ((r as unknown as { course: { allowed_langs?: string[] } | null }).course?.allowed_langs ?? []))
              .map((l) => langMap[l.toLowerCase()] ?? l),
          ),
        );
        return {
          jobs: (jobs ?? []) as PlacementJob[],
          cv: (cv ?? null) as StudentCvProfile | null,
          actions: (actions ?? []) as StudentJobAction[],
          applications: (apps ?? []) as JobApplication[],
          news: (news ?? []) as CareerNewsItem[],
          verifiedSkills,
        };
      } catch {
        return { jobs: [], cv: null, actions: [], applications: [], news: [], verifiedSkills: [] };
      }
    },
  });

  async function startCourseInstantTest(testId: string) {
    setLaunchingTestId(testId);
    try {
      const res = await rpc<{ attempt_id: string }>('student_start_course_instant_test', {
        p_test_id: testId,
      });
      navigate(`/student/instant-test/${res.attempt_id}`);
    } catch (err) {
      setJoinMsg({ text: errorMessage(err), ok: false });
    } finally {
      setLaunchingTestId(null);
    }
  }

  const hasPendingOrLiveInstant = (data?.instantTests ?? []).some(
    (t) => t.status === 'scheduled' || t.status === 'active' || t.approval_status === 'pending',
  );

  useEffect(() => {
    if (!uid || !hasPendingOrLiveInstant) return;
    const channel = supabase
      .channel(`student-home-instant-${uid}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'instant_tests' },
        () => reload(),
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'instant_test_participants', filter: `student_id=eq.${uid}` },
        () => reload(),
      )
      .subscribe();

    const pollId = window.setInterval(() => {
      if (document.visibilityState === 'visible') reload();
    }, 10_000);

    return () => {
      window.clearInterval(pollId);
      void supabase.removeChannel(channel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, hasPendingOrLiveInstant]);

  async function handleJoin(e: FormEvent) {
    e.preventDefault();
    setJoinMsg(null);
    setBusyJoin(true);
    try {
      const res = await rpc<{ status: string; batch_name?: string; course_code?: string }>('student_request_join_class', {
        p_code: classCode.trim(),
      });
      setClassCode('');
      setJoinMsg({
        text:
          res.status === 'already_enrolled'
            ? 'You are already enrolled in this course.'
            : `Join request sent for ${res.course_code ?? 'course'} (${res.batch_name ?? 'batch'}). Waiting for faculty approval.`,
        ok: true,
      });
      reload();
    } catch (err) {
      setJoinMsg({ text: errorMessage(err), ok: false });
    } finally {
      setBusyJoin(false);
    }
  }

  async function submitJoinLiveTest(code: string, prn?: string) {
    setJoinMsg(null);
    setBusyLiveTestJoin(true);
    try {
      const res = await rpc<{ status: string; attempt_id?: string; topic?: string }>(
        'student_request_join_instant_test',
        {
          p_code: code,
          ...(prn ? { p_prn: prn } : {}),
        },
      );
      setLiveTestCode('');
      setNeedsRollNoForCode(null);
      setRollNoInput('');
      if (res.status === 'approved' && res.attempt_id) {
        navigate(`/student/instant-test/${res.attempt_id}`);
        return;
      }
      setJoinMsg({
        text:
          res.status === 'approved_waiting_start'
            ? `You are approved for "${res.topic ?? 'test'}". Waiting for faculty to activate the test.`
            : `Join request sent for "${res.topic ?? 'live test'}". Faculty must approve before you can enter and appear in reports.`,
        ok: true,
      });
      reload();
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      if (raw.includes('roll_no_required')) {
        setNeedsRollNoForCode(code);
      }
      setJoinMsg({ text: errorMessage(err), ok: false });
    } finally {
      setBusyLiveTestJoin(false);
    }
  }

  async function handleJoinLiveTest(e: FormEvent) {
    e.preventDefault();
    if (!liveTestCode.trim()) return;
    await submitJoinLiveTest(liveTestCode.trim().toUpperCase());
  }

  const [selectedTodaySessionId, setSelectedTodaySessionId] = useState<string>('');
  const today = todayIso();
  const activeSessions = [...(data?.sessions ?? [])]
    .filter((s) => s.status === 'active' || s.status === 'conducted')
    .sort((a, b) => {
      const aToday = a.scheduled_date === today ? 1 : 0;
      const bToday = b.scheduled_date === today ? 1 : 0;
      if (aToday !== bToday) return bToday - aToday;
      const aActive = a.status === 'active' ? 1 : 0;
      const bActive = b.status === 'active' ? 1 : 0;
      if (aActive !== bActive) return bActive - aActive;
      return String(b.scheduled_date ?? '').localeCompare(String(a.scheduled_date ?? ''));
    });
  const todaySession =
    (selectedTodaySessionId ? activeSessions.find((s) => s.id === selectedTodaySessionId) : undefined) ??
    activeSessions[0] ??
    null;

  const todayCourse = todaySession
    ? (data?.courses ?? []).find((c) => c.id === todaySession.course_id) ?? null
    : null;
  const todayEnrollment = todayCourse
    ? (data?.enrollments ?? []).find((e) => e.course_id === todayCourse.id)
    : undefined;
  const todayBatch = todayEnrollment
    ? (data?.batches ?? []).find((b) => b.id === todayEnrollment.batch_id) ?? null
    : null;

  const todayPre = todaySession
    ? (data?.attempts ?? []).find((a) => a.session_id === todaySession.id && a.bank === 'pre')
    : undefined;
  const todayPost = todaySession
    ? (data?.attempts ?? []).find((a) => a.session_id === todaySession.id && a.bank === 'post')
    : undefined;

  const todayPickedQs = todaySession
    ? (data?.sessionQuestions ?? []).filter((sq) => sq.session_id === todaySession.id)
    : [];
  const todayAllHiddenPassed =
    todayPickedQs.length >= 2 &&
    todayPickedQs.every((sq) =>
      (data?.submissions ?? []).some(
        (sub) =>
          sub.question_id === sq.question_id &&
          sub.mode === 'submit' &&
          sub.hidden_total > 0 &&
          sub.hidden_passed >= sub.hidden_total,
      ),
    );

  // Build simple current/anchor month grid
  const anchorIso = todaySession?.scheduled_date ?? today;
  const anchorDate = new Date(`${anchorIso}T00:00:00Z`);
  const monthLabel = new Intl.DateTimeFormat('en-IN', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(anchorDate);

  const courseById = new Map((data?.courses ?? []).map((c) => [c.id, c]));
  const labCalendarEvents: CalendarOverlayEvent[] = (data?.sessions ?? [])
    .filter((s) => Boolean(s.scheduled_date))
    .map((s) => {
      const co = courseById.get(s.course_id);
      return {
        day: s.scheduled_date!,
        kind: 'academic_event',
        event_type: 'Lab',
        label: `${co?.code ?? 'Lab'} S${s.n}: ${s.topic}`,
        href: `/student/lab/${s.id}`,
        ctaLabel: 'Open lab',
      };
    });

  return (
    <StudentShell
      activeTab="home"
      hasTodayLab={Boolean(todaySession)}
      hasScheduledExam={Boolean(liveEndsem || scheduledEndsem)}
      todaySessionId={todaySession?.id ?? null}
    >
      <div className="st-stack-lg">
        <div className="st-row-split-end">
          <div>
            <div className="page-kicker">STUDENT WORKSPACE</div>
            <h1 className="page-title">Home · {monthLabel}</h1>
          </div>

          <div className="home-top-actions st-row-wrap">
            <button
              type="button"
              className="btn btn-primary"
              aria-expanded={joinOpen}
              onClick={() => setJoinOpen((o) => !o)}
            >
              {joinOpen ? 'Close join panel' : 'Join with code'}
            </button>
          </div>
        </div>

        {joinOpen ? (
          <JoinCodeCard
            joinTab={joinTab}
            onTabChange={setJoinTab}
            classCode={classCode}
            onClassCodeChange={setClassCode}
            liveTestCode={liveTestCode}
            onLiveTestCodeChange={setLiveTestCode}
            busyJoin={busyJoin}
            busyLiveTestJoin={busyLiveTestJoin}
            onSubmitClass={handleJoin}
            onSubmitLiveTest={handleJoinLiveTest}
          />
        ) : null}

        {needsRollNoForCode ? (
          <Card title="Save Roll No / PRN">
            <form
              className="st-row-wrap"
              onSubmit={(e) => {
                e.preventDefault();
                if (!rollNoInput.trim()) return;
                void submitJoinLiveTest(needsRollNoForCode, rollNoInput.trim());
              }}
            >
              <input
                type="text"
                className="input field-sm"
                placeholder="Enter your Roll No / PRN"
                value={rollNoInput}
                onChange={(e) => setRollNoInput(e.target.value)}
                aria-label="Roll No or PRN"
              />
              <button
                type="submit"
                className="btn btn-primary"
                disabled={busyLiveTestJoin || !rollNoInput.trim()}
              >
                {busyLiveTestJoin ? 'Saving…' : 'Save & join'}
              </button>
            </form>
          </Card>
        ) : null}

        {joinMsg ? <Banner tone={joinMsg.ok ? 'ok' : 'err'}>{joinMsg.text}</Banner> : null}
        {data && data.classJoinRequests.some((r) => r.status === 'pending') ? (
          <Card title="Pending class join requests">
            <div className="st-stack-xs">
              {data.classJoinRequests
                .filter((r) => r.status === 'pending')
                .map((r) => (
                  <div key={r.id} className="st-row-between st-text-13">
                    <span>
                      <strong>{r.course_code}</strong> · {r.course_title} ({r.batch_name}, code <span className="mono">{r.class_code}</span>)
                    </span>
                    <Chip tone="warn">Pending faculty approval</Chip>
                  </div>
                ))}
            </div>
          </Card>
        ) : null}
        {error ? <ErrorState message={error} onRetry={reload} /> : null}
        {loading && !data ? <Skeleton variant="card" rows={3} label="Loading student courses…" /> : null}

        {data ? (() => {
          const liveReadyTest = data.instantTests.find(
            (t) =>
              t.status === 'active' &&
              t.active &&
              (t.approval_status ?? 'approved') === 'approved' &&
              !t.submitted_at,
          );
          const upcomingInstantTest = data.instantTests.find(
            (t) => !t.submitted_at && (t.status === 'scheduled' || t.approval_status === 'pending'),
          );
          const nextDeadline = data.classTasks[0] ?? null;
          return (
            <TodayActionCard
              liveEndsem={liveEndsem}
              scheduledEndsem={scheduledEndsem}
              liveReadyTest={liveReadyTest}
              upcomingInstantTest={upcomingInstantTest}
              todaySession={todaySession}
              todayCourse={todayCourse}
              todayBatch={todayBatch}
              nextDeadline={nextDeadline}
              launchingTestId={launchingTestId}
              onEnterTest={(attemptId) => navigate(`/student/instant-test/${attemptId}`)}
              onStartCourseTest={(testId) => void startCourseInstantTest(testId)}
            />
          );
        })() : null}

        {data ? (
          <CurrentSemTimetableSection
            enrolledCourses={data.courses}
            uid={uid}
          />
        ) : null}

        {data ? (
          <HomeDualPulse
            academic={data}
            minAttendancePct={institution?.min_attendance_pct ?? 75}
            career={careerData ?? null}
            careerLoading={careerLoading}
          />
        ) : null}

        {data ? (() => {
          const liveInstantTests = data.instantTests.filter(
            (t) => !t.submitted_at && ((t.status === 'active' && t.active) || t.status === 'scheduled' || t.approval_status === 'pending'),
          );
          const liveActiveSessions = activeSessions.filter((s) => s.status === 'active');
          if (liveInstantTests.length === 0 && liveActiveSessions.length === 0 && data.classTasks.length === 0) return null;
          return (
          <Card title="Assessment & submission notifications">
            <div className="st-stack-xs">
              {liveInstantTests.map((t) => {
                const isLive = t.status === 'active' && t.active;
                const approval = t.approval_status ?? 'approved';
                const attendancePresent = t.attendance_status === 'present';
                const canEnter = approval === 'approved' && isLive && attendancePresent;
                return (
                  <button
                    key={t.test_id}
                    type="button"
                    disabled={launchingTestId === t.test_id || approval === 'pending' || approval === 'rejected'}
                    onClick={async () => {
                      if (approval !== 'approved') return;
                      if (!attendancePresent) {
                        setJoinMsg({
                          text:
                            t.attendance_status === 'absent'
                              ? 'You are marked absent for this test. Contact your faculty to proceed.'
                              : 'Mark your attendance to attend this test. Contact your faculty to proceed.',
                          ok: false,
                        });
                        return;
                      }
                      if (t.attempt_id) {
                        navigate(`/student/instant-test/${t.attempt_id}`);
                        return;
                      }
                      if (!isLive) {
                        setJoinMsg({ text: `Test "${t.topic}" is not active yet.`, ok: false });
                        return;
                      }
                      setLaunchingTestId(t.test_id);
                      try {
                        const res = await rpc<{ attempt_id: string }>('student_start_course_instant_test', {
                          p_test_id: t.test_id,
                        });
                        navigate(`/student/instant-test/${res.attempt_id}`);
                      } catch (err) {
                        setJoinMsg({ text: errorMessage(err), ok: false });
                      } finally {
                        setLaunchingTestId(null);
                      }
                    }}
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 10,
                      width: '100%',
                      textAlign: 'left',
                      padding: '10px 12px',
                      borderRadius: 6,
                      border: canEnter ? '1.5px solid #16A34A' : '1px solid var(--border)',
                      background: canEnter ? 'rgba(22, 163, 74, 0.08)' : 'var(--surface)',
                      color: 'var(--text)',
                      cursor: 'pointer',
                    }}
                  >
                    <div>
                      <div className="st-item-title">
                        {t.course_code} · Coding test: {t.topic}
                      </div>
                      <div className="mono st-item-meta" >
                        Code {t.test_code} · {t.total_marks} marks
                        {t.scheduled_at ? ` · ${formatDateTimeIst(t.scheduled_at)}` : ''}
                        {t.marks_approved && t.final_score !== null ? ` · Final: ${t.final_score}/${t.total_marks}` : ''}
                      </div>
                      {isLive && !attendancePresent ? (
                        <div className="st-err-note">
                          Mark your attendance to attend this test. Contact your faculty to proceed.
                        </div>
                      ) : null}
                    </div>
                    <div className="st-inline-row">
                      {approval === 'pending' ? (
                        <Chip tone="warn">Pending faculty approval</Chip>
                      ) : approval === 'rejected' ? (
                        <Chip tone="bad">Declined</Chip>
                      ) : isLive && !attendancePresent ? (
                        <Chip tone={t.attendance_status === 'absent' ? 'bad' : 'warn'}>
                          {t.attendance_status === 'absent' ? 'Absent' : 'Attendance not marked'}
                        </Chip>
                      ) : (
                        <Chip tone={canEnter ? 'good' : t.status === 'scheduled' ? 'warn' : 'neutral'}>
                          {canEnter ? 'Live · Open portal' : t.status}
                        </Chip>
                      )}
                    </div>
                  </button>
                );
              })}

              {activeSessions
                .filter((s) => s.status === 'active')
                .map((s) => {
                  const co = courseById.get(s.course_id);
                  return (
                    <Link
                      key={s.id}
                      to={`/student/lab/${s.id}`}
                      onClick={enterFullscreen}
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 10,
                        padding: '10px 12px',
                        borderRadius: 6,
                        border: '1px solid var(--border)',
                        background: 'var(--surface-alt)',
                        color: 'inherit',
                        textDecoration: 'none',
                      }}
                    >
                      <div>
                        <div className="st-item-title">
                          {co?.code ?? 'Lab'} · S{s.n}: {s.topic}
                        </div>
                        <div className="mono st-item-meta" >
                          {s.scheduled_date ? formatDateIst(s.scheduled_date) : 'Active lab session'}
                        </div>
                      </div>
                      <Chip tone="good">Active lab · Open</Chip>
                    </Link>
                  );
                })}

              {data.classTasks.map((task) => {
                const co = courseById.get(task.course_id);
                return (
                  <Link
                    key={task.id}
                    to={`/student/c/${task.course_id}/classroom`}
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 10,
                      padding: '10px 12px',
                      borderRadius: 6,
                      border: '1px solid var(--border)',
                      background: 'var(--surface)',
                      color: 'inherit',
                      textDecoration: 'none',
                    }}
                  >
                    <div>
                      <div className="st-item-title">
                        {co?.code ?? 'Course'} · {task.title}
                      </div>
                      <div className="mono st-item-meta" >
                        Due: {task.due_at ? formatDateTimeIst(task.due_at) : '—'}
                      </div>
                    </div>
                    <Chip tone="warn">Submission due</Chip>
                  </Link>
                );
              })}
            </div>
          </Card>
          );
        })() : null}

        {data && data.courses.length === 0 ? (
          <Empty
            title="No courses enrolled yet"
            body="Enter the 6-character class code from your faculty invite above."
          />
        ) : null}

        {data && data.courses.length > 0 ? (
          <div className="st-courses-scroll">
            {data.courses.map((c) => {
              const cSessions = data.sessions.filter(
                (s) => s.course_id === c.id && (s.status === 'active' || s.status === 'conducted'),
              );
              const totals = cSessions.map((sess) => {
                const sRun = data.sessionRuns.find((r) => r.session_id === sess.id);
                const att = sRun
                  ? data.attendance.find((a) => a.session_run_id === sRun.id)?.state ?? null
                  : null;
                const pre = data.attempts.find((a) => a.session_id === sess.id && a.bank === 'pre');
                const post = data.attempts.find((a) => a.session_id === sess.id && a.bank === 'post');
                const viva = data.vivas.find((v) => v.session_id === sess.id);
                const sQs = data.sessionQuestions.filter((sq) => sq.session_id === sess.id);
                const qInputs = sQs.map((sq) => {
                  const mySubs = data.submissions.filter((sub) => sub.question_id === sq.question_id);
                  return {
                    visPassed: Math.max(0, ...mySubs.map((x) => x.visible_passed)),
                    visTotal: Math.max(2, ...mySubs.map((x) => x.visible_total)),
                    hidPassed: Math.max(0, ...mySubs.map((x) => x.hidden_passed)),
                    hidTotal: Math.max(3, ...mySubs.map((x) => x.hidden_total)),
                  };
                });
                return sessionMarks(
                  {
                    attendance: att,
                    preCorrect: pre?.score ?? 0,
                    postCorrect: post?.score ?? 0,
                    questions: qInputs,
                    viva: Number(viva?.marks ?? 0),
                  },
                  c.rubric,
                ).total;
              });

              const attStates = data.attendance
                .filter((a) => data.sessionRuns.some((r) => r.id === a.session_run_id && cSessions.some((s) => s.id === r.session_id)))
                .map((a) => a.state);
              const internalScore = internalOutOf100(totals);
              const attScore = attendancePct(attStates);
              const nextSess = cSessions.find((s) => s.scheduled_date === today) ?? cSessions[0] ?? null;
              const cEnrollment = data.enrollments.find((e) => e.course_id === c.id);
              const cBatch = cEnrollment
                ? data.batches.find((b) => b.id === cEnrollment.batch_id) ?? null
                : null;
              const batchMeta = [cBatch?.slot, cBatch?.room].filter(Boolean).join(' · ');

              return (
                <CourseSummaryCard
                  key={c.id}
                  course={c}
                  batchName={cBatch?.name ?? null}
                  batchMeta={batchMeta}
                  internalScore={internalScore}
                  attScore={attScore}
                  minAttPct={institution?.min_attendance_pct ?? 75}
                  activeSessionCount={cSessions.length}
                  nextSessionId={nextSess?.id ?? null}
                  singleCourse={data.courses.length === 1}
                  onOpenRubric={() => setRubricCourse(c)}
                />
              );
            })}
          </div>
        ) : null}

        <div className="grid-2" style={{ alignItems: 'start', gap: 16 }}>
          <div className="home-side-col st-stack-md" >
            <Card title="Today">
              {todaySession && todayCourse ? (
                <div className="st-stack-sm st-text-13">
                  {activeSessions.length > 1 ? (
                    <select
                      className="field field-sm"
                      aria-label="Select active lab"
                      value={todaySession.id}
                      onChange={(e) => setSelectedTodaySessionId(e.target.value)}
                    >
                      {activeSessions.map((s) => {
                        const c = (data?.courses ?? []).find((x) => x.id === s.course_id);
                        return (
                          <option key={s.id} value={s.id}>
                            {c ? `${c.code} · ${c.title}` : 'Course'} · S{s.n}
                          </option>
                        );
                      })}
                    </select>
                  ) : null}
                  <div className="st-bold">
                    {todayCourse.code} · S{todaySession.n} {todaySession.topic}
                  </div>
                  {todayBatch ? (
                    <div className="mono st-muted-sm" >
                      {[todayBatch.name, todayBatch.slot, todayBatch.room].filter(Boolean).join(' · ')}
                    </div>
                  ) : null}

                  <div className="st-row-between">
                    <span>Pre-test</span>
                    {todayPre?.submitted_at ? (
                      <Chip tone="good">Scored {todayPre.score ?? 0}/5</Chip>
                    ) : (
                      <Link className="btn field-sm" to={`/student/test/${todaySession.id}/pre`}>
                        Take it now
                      </Link>
                    )}
                  </div>

                  <div className="st-row-between">
                    <span>Post-test</span>
                    {todayPost?.submitted_at ? (
                      <Chip tone="good">Scored {todayPost.score ?? 0}/5</Chip>
                    ) : todayAllHiddenPassed ? (
                      <Link className="btn btn-teal field-sm" to={`/student/test/${todaySession.id}/post`}>
                        Start post-test
                      </Link>
                    ) : (
                      <Chip tone="neutral">Locked until hidden pass</Chip>
                    )}
                  </div>

                  <Link className="btn btn-teal" to={`/student/lab/${todaySession.id}`} onClick={enterFullscreen}>
                    Open today&apos;s lab
                  </Link>
                </div>
              ) : (
                <div className="st-muted-md">
                  No active lab sessions scheduled right now.
                </div>
              )}
            </Card>

            <Card title="Coming up">
              {activeSessions.length === 0 ? (
                <div className="st-muted-sm">No upcoming active sessions.</div>
              ) : (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                    fontSize: 12,
                    maxHeight: activeSessions.length > 3 ? 110 : undefined,
                    overflowY: activeSessions.length > 3 ? 'auto' : undefined,
                    paddingRight: activeSessions.length > 3 ? 4 : undefined,
                  }}
                >
                  {activeSessions.map((s) => (
                    <div
                      key={s.id}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: 8,
                        paddingTop: 6,
                        borderTop: '1px solid var(--border-soft)',
                      }}
                    >
                      <span>
                        <strong className="mono">S{s.n}</strong> {s.topic}
                      </span>
                      <span className="mono st-muted" >
                        {s.scheduled_date ? formatDateIst(s.scheduled_date) : '—'}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </Card>

            <Card title="Previous tests">
              {(() => {
                const prevTests = (data?.instantTests ?? []).filter(
                  (t) =>
                    Boolean(t.submitted_at) ||
                    (!(t.status === 'active' && t.active) && t.status !== 'scheduled' && t.approval_status !== 'pending'),
                );
                if (prevTests.length === 0) {
                  return <div className="st-muted-sm">No previous tests yet.</div>;
                }
                return (
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                      maxHeight: prevTests.length > 3 ? 174 : undefined,
                      overflowY: prevTests.length > 3 ? 'auto' : undefined,
                      paddingRight: prevTests.length > 3 ? 4 : undefined,
                    }}
                  >
                    {prevTests.map((t) => {
                      const isAbsent =
                        t.attendance_status === 'absent' ||
                        (t.attendance_status !== 'present' && !t.attempt_id && t.approval_status !== 'rejected');
                      return (
                        <div
                          key={t.test_id}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 8,
                            paddingTop: 6,
                            borderTop: '1px solid var(--border-soft)',
                            fontSize: 12,
                          }}
                        >
                          <div>
                            <div className="st-bold">{t.course_code} · {t.topic}</div>
                            <div className="mono st-muted-sm" >
                              Code {t.test_code} · {t.marks_approved && t.final_score !== null ? `${t.final_score}/${t.total_marks}` : `${t.total_marks} marks`}
                            </div>
                          </div>
                          <Chip tone={t.approval_status === 'rejected' || isAbsent ? 'bad' : 'neutral'}>
                            {t.approval_status === 'rejected' ? 'Declined' : isAbsent ? 'Absent' : t.status}
                          </Chip>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
            </Card>

            <Card title="Current Semester Status">
              {(() => {
                const currentCourses = (data?.courses ?? []).filter((c) => c.final_status !== 'coe_accepted');
                if (currentCourses.length === 0) {
                  return (
                    <div className="st-muted-sm">
                      No active courses this semester yet.
                    </div>
                  );
                }
                return (
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                      maxHeight: currentCourses.length > 3 ? 196 : undefined,
                      overflowY: currentCourses.length > 3 ? 'auto' : undefined,
                      paddingRight: currentCourses.length > 3 ? 4 : undefined,
                    }}
                  >
                    {currentCourses.map((c) => {
                      const allSess = (data?.sessions ?? []).filter((s) => s.course_id === c.id);
                      const doneSess = allSess.filter((s) => s.status === 'conducted').length;
                      const pct = allSess.length > 0 ? Math.round((doneSess / allSess.length) * 100) : 0;
                      return (
                        <Link
                          key={c.id}
                          to={`/student/classroom?course=${c.id}`}
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 6,
                            padding: '8px 10px',
                            borderRadius: 6,
                            border: '1px solid var(--border-soft)',
                            background: 'var(--surface-alt)',
                            textDecoration: 'none',
                            color: 'inherit',
                          }}
                        >
                          <div className="st-row-between st-text-sm">
                            <span className="st-bold">
                              <span className="mono">{c.code}</span> · {c.title}
                            </span>
                            <span className="mono st-muted-sm" >
                              {doneSess}/{allSess.length} ({pct}%)
                            </span>
                          </div>
                          <div
                            role="progressbar"
                            aria-valuenow={pct}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-label={`${c.code} progress`}
                            style={{
                              width: '100%',
                              height: 7,
                              borderRadius: 999,
                              background: 'var(--border-soft)',
                              overflow: 'hidden',
                            }}
                          >
                            <div
                              style={{
                                width: `${pct}%`,
                                height: '100%',
                                borderRadius: 999,
                                background: 'var(--teal)',
                                transition: 'width 200ms ease',
                              }}
                            />
                          </div>
                        </Link>
                      );
                    })}
                  </div>
                );
              })()}
            </Card>

            <Card title="Previous semesters">
              {(() => {
                const prevSemCourses = (data?.courses ?? []).filter((c) => c.final_status === 'coe_accepted');
                if (prevSemCourses.length === 0) {
                  return (
                    <div className="st-muted-sm">
                      Completed courses accepted by the CoE appear here with verified lab files.
                    </div>
                  );
                }
                return (
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                      maxHeight: prevSemCourses.length > 3 ? 132 : undefined,
                      overflowY: prevSemCourses.length > 3 ? 'auto' : undefined,
                      paddingRight: prevSemCourses.length > 3 ? 4 : undefined,
                    }}
                  >
                    {prevSemCourses.map((c) => (
                      <div
                        key={c.id}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 8,
                          fontSize: 12,
                          paddingTop: 6,
                          borderTop: '1px solid var(--border-soft)',
                        }}
                      >
                        <span>
                          <strong className="mono">{c.code}</strong> · {c.title}
                        </span>
                        <Link className="btn field-sm" to={`/student/lab-file?course=${c.id}`}>
                          Lab file
                        </Link>
                      </div>
                    ))}
                  </div>
                );
              })()}
            </Card>
          </div>

          <div className="st-full-w">
            <InteractiveAcademicCalendar
              title="Calendar, lab schedule & meetings"
              extraEvents={labCalendarEvents}
            />
          </div>
        </div>

        <CalendarLinkCard />
        <HierarchyMeetingsCard
          title="My meeting requests"
          allowNotify={false}
          allowRequest={false}
        />

        {todaySession && todaySession.status === 'active' ? (
          <div className="mobile-sticky-lab-cta">
            <Link className="btn btn-teal st-full-btn" to={`/student/lab/${todaySession.id}`} onClick={enterFullscreen} >
              Open today&apos;s lab · S{todaySession.n}
            </Link>
          </div>
        ) : null}

        <Modal
          open={rubricCourse !== null}
          title={rubricCourse ? `How is ${rubricCourse.code} internal score calculated?` : 'Rubric'}
          onClose={() => setRubricCourse(null)}
        >
          {rubricCourse ? (() => {
            const rb = rubricCourse.rubric;
            const totalPerSession = rb.att + rb.pre + rb.post + rb.vis + rb.hid + rb.viva;
            const rows = [
              { label: 'Attendance', weight: rb.att },
              { label: 'Pre-test', weight: rb.pre },
              { label: 'Post-test', weight: rb.post },
              { label: 'Visible test cases', weight: rb.vis },
              { label: 'Hidden test cases', weight: rb.hid },
              { label: 'Viva', weight: rb.viva },
            ];
            return (
              <div className="st-stack-sm st-text-13">
                <p className="st-muted">
                  Each conducted session is scored out of {totalPerSession} raw marks and averaged across sessions to scale to 100.
                </p>
                <table className="responsive-table" >
                  <thead>
                    <tr >
                      <th >Component</th>
                      <th className="st-num">Weight / session</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.label} >
                        <td data-label="Component" >{r.label}</td>
                        <td data-label="Weight" className="mono st-num" >
                          {r.weight}
                        </td>
                      </tr>
                    ))}
                    <tr>
                      <td data-label="Total" className="st-bold">Session raw total</td>
                      <td data-label="Total" className="mono st-num st-bold" >
                        {totalPerSession}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            );
          })() : null}
        </Modal>
      </div>
    </StudentShell>
  );
}

function CurrentSemTimetableSection({
  enrolledCourses,
  uid,
}: {
  enrolledCourses: StudentHomeSummary['courses'];
  uid: string;
}) {
  const { data: approvedTimetables = [], isLoading } = useQuery<SectionTimetableRecord[]>({
    queryKey: ['student', 'approved-timetables', uid],
    enabled: Boolean(uid),
    queryFn: async () => {
      try {
        const res = await rpc<SectionTimetableRecord[]>('student_approved_timetables');
        if (Array.isArray(res) && res.length > 0) return res;
      } catch {
        // Fallback when migration 0141 is not yet pushed on remote DB
      }
      return matchApprovedTimetablesForStudent(readLocalSectionTimetables(), enrolledCourses);
    },
  });

  const active = approvedTimetables[0] ?? null;
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
  const todayDayName = dayNames[new Date().getDay()] ?? 'Mon';

  return (
    <section id="current-sem-timetable" aria-label="Current semester timetable">
      <Card
        title="Current Semester Timetable"
        actions={
          active ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              <Chip tone="neutral">{active.class_label}</Chip>
              <Chip tone="good">Approved by HOD</Chip>
            </div>
          ) : (
            <Chip tone="neutral">Current Sem</Chip>
          )
        }
        flush={Boolean(active)}
      >
        {isLoading ? (
          <div style={{ padding: 14, fontSize: 13, color: 'var(--muted)' }}>
            Loading current semester timetable…
          </div>
        ) : !active ? (
          <div style={{ fontSize: 13, color: 'var(--muted)' }}>
            No HOD-approved timetable published for your current semester section yet. Once your faculty submits and HOD approves your section timetable, it appears here automatically.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ overflowX: 'auto' }}>
              <table className="responsive-table">
                <thead>
                  <tr>
                    <th>Day</th>
                    {(active.periods ?? []).map((p) => (
                      <th key={p.periodNo}>
                        <div>{p.label}</div>
                        <div className="mono" style={{ fontSize: 11, fontWeight: 400, color: 'var(--muted)' }}>
                          {p.startTime} – {p.endTime}
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {TIMETABLE_DAYS.map((day) => {
                    const isToday = day === todayDayName;
                    return (
                      <tr
                        key={day}
                        style={
                          isToday
                            ? { background: 'rgba(13, 148, 136, 0.08)' }
                            : undefined
                        }
                      >
                        <td data-label="Day" className="mono">
                          <strong>{day}</strong>
                          {isToday ? (
                            <span style={{ marginLeft: 6, fontSize: 10, color: 'var(--teal)', fontWeight: 700 }}>
                              TODAY
                            </span>
                          ) : null}
                        </td>
                        {(active.periods ?? []).map((p) => {
                          const key = timetableCellKey(day, p.periodNo);
                          // Merge across multiple faculty approved timetables for this same section cleanly
                          const matchedEntry = approvedTimetables
                            .map((tt) => ({
                              slot: tt.entries?.[key],
                              facultyName: tt.faculty_name,
                            }))
                            .find((x) => x.slot && x.slot.subject?.trim());
                          const slot = matchedEntry?.slot;
                          return (
                            <td
                              key={p.periodNo}
                              data-label={`${p.label} (${p.startTime}-${p.endTime})`}
                            >
                              {slot && slot.subject?.trim() ? (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                  <strong style={{ fontSize: 12 }}>{slot.subject}</strong>
                                  <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                                    {[
                                      slot.kind ? slot.kind.toUpperCase() : '',
                                      slot.roomOrBatch,
                                      matchedEntry?.facultyName,
                                    ]
                                      .filter(Boolean)
                                      .join(' · ')}
                                  </div>
                                </div>
                              ) : (
                                <span style={{ color: 'var(--muted)' }}>—</span>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Card>
    </section>
  );
}

