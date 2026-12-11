import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { NotificationBell } from '../../../components/NotificationBell';
import { ThemeToggle } from '../../../components/ThemeToggle';
import { TopbarClock } from '../../../components/TopbarClock';
import { AppFooter, Banner, Elzeo, Wordmark } from '../../../components/ui';
import { todayIso } from '../../../lib/format';
import { parseAskCommand, type FacultyStepId } from '../../../lib/logic/ask';
import { computeNextBestActions } from '../../../lib/logic/nextBestActions';
import { usagePct } from '../../../lib/logic/credits';
import type { AiUsageSummary, Batch, Course, SessionRow } from '../../../lib/types';

interface StepDef {
  id: FacultyStepId;
  num: number;
  label: string;
  phase: 'Plan' | 'Prepare' | 'Run' | 'Complete';
  done: boolean;
  locked: boolean;
  lockReason?: string;
  meta: string;
}

const STEP_META: Record<FacultyStepId, { kicker: string; title: string; lead: string }> = {
  setup: {
    kicker: 'Step 1 · Plan',
    title: 'Course setup',
    lead: 'Outcomes, CO–PO map & rubric.',
  },
  batches: {
    kicker: 'Step 2 · Plan',
    title: 'Batches',
    lead: 'Roster & lab batches (max 65/batch).',
  },
  plan: {
    kicker: 'Step 3 · Plan',
    title: 'Session plan',
    lead: 'Lab schedule, COs & test windows.',
  },
  questions: {
    kicker: 'Step 4 · Prepare',
    title: 'Lab questions',
    lead: '2 approved questions per session.',
  },
  banks: {
    kicker: 'Step 5 · Prepare',
    title: 'Pre/post banks',
    lead: '45 pre & 45 post MCQs per session.',
  },
  sessions: {
    kicker: 'Step 6 · Run',
    title: 'Sessions',
    lead: 'Attendance, pre-test & live monitor.',
  },
  attendance: {
    kicker: 'Step 7 · Run',
    title: 'Class Attendance',
    lead: 'Live >80% portal liveness, manual overrides, PDF & <75% alerts.',
  },
  classroom: {
    kicker: 'Step 8 · Run',
    title: 'Classroom',
    lead: 'Tasks, resources, engagements & evaluations.',
  },
  instant: {
    kicker: 'Instant test',
    title: 'Instant coding test',
    lead: 'Quick coding test with join code.',
  },
  practice: {
    kicker: 'Practice',
    title: 'Practice',
    lead: 'Ungraded practice sets.',
  },
  assessments: {
    kicker: 'Step 9 · Run',
    title: 'Assessments',
    lead: 'End-sem practical workflow.',
  },
  reports: {
    kicker: 'Step 10 · Complete',
    title: 'Reports',
    lead: 'Course file, attainment & lab files.',
  },
};

export function FacultyShell({
  course,
  activeStep,
  coCount,
  rubricTotal,
  batches,
  sessions,
  pickedSessionsCount = 0,
  banksReadySessionsCount = 0,
  aiUsage,
  facultyName,
  isHod,
  onSignOut,
  children,
}: {
  course: Course;
  activeStep: FacultyStepId;
  coCount: number;
  rubricTotal: number;
  batches: readonly Batch[];
  sessions: readonly SessionRow[];
  pickedSessionsCount?: number;
  banksReadySessionsCount?: number;
  aiUsage: AiUsageSummary | null;
  facultyName: string;
  isHod: boolean;
  onSignOut: () => void;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const [cmd, setCmd] = useState('');
  const [askReply, setAskReply] = useState<string | null>(null);
  const [railHidden, setRailHidden] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 900 : false,
  );
  const [assistHidden, setAssistHidden] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 1100 : false,
  );

  const planApproved = course.plan_status === 'approved';
  const activeCount = sessions.filter((s) => s.status === 'active' || s.status === 'conducted').length;
  const doneSteps = [
    planApproved,
    batches.length > 0,
    sessions.length > 0 && activeCount === sessions.length,
    sessions.length > 0 && pickedSessionsCount === sessions.length,
    sessions.length > 0 && banksReadySessionsCount === sessions.length,
  ].filter(Boolean).length;

  const prepLockReason =
    !planApproved && sessions.length === 0
      ? 'Needs HOD approval + 1 planned session.'
      : !planApproved
        ? 'Needs HOD approval (Step 1).'
        : sessions.length === 0
          ? 'Needs 1 planned session (Step 3).'
          : undefined;

  const sessionsLockReason =
    activeCount === 0
      ? !planApproved
        ? 'Needs HOD approval + active session.'
        : sessions.length === 0
          ? 'Create session plan first.'
          : pickedSessionsCount === 0
            ? 'Approve 2 questions + test banks first.'
            : banksReadySessionsCount === 0
              ? 'Approve pre/post banks (Step 5).'
              : 'Activate at least 1 session.'
      : undefined;

  const batchPlanLockReason =
    !planApproved && batches.length === 0
      ? 'Needs HOD approval + 1 batch.'
      : !planApproved
        ? 'Needs HOD approval (Step 1).'
        : batches.length === 0
          ? 'Create 1 batch (Step 2).'
          : undefined;

  const reportsLockReason = !planApproved
    ? 'Needs HOD approval (Step 1).'
    : undefined;

  const steps: StepDef[] = [
    {
      id: 'setup',
      num: 1,
      label: 'Course setup',
      phase: 'Plan',
      done: planApproved,
      locked: false,
      meta: planApproved ? 'HOD ok' : course.plan_status,
    },
    {
      id: 'batches',
      num: 2,
      label: 'Batches',
      phase: 'Plan',
      done: batches.length > 0,
      locked: false,
      meta: String(batches.length),
    },
    {
      id: 'plan',
      num: 3,
      label: 'Session plan',
      phase: 'Plan',
      done: sessions.length > 0 && activeCount === sessions.length,
      locked: false,
      meta: `${activeCount}/${sessions.length || 30}`,
    },
    {
      id: 'questions',
      num: 4,
      label: 'Lab questions',
      phase: 'Prepare',
      done: sessions.length > 0 && pickedSessionsCount === sessions.length,
      locked: !planApproved || sessions.length === 0,
      lockReason: prepLockReason,
      meta: `${pickedSessionsCount}/${sessions.length || 30}`,
    },
    {
      id: 'banks',
      num: 5,
      label: 'Pre/post-test banks',
      phase: 'Prepare',
      done: sessions.length > 0 && banksReadySessionsCount === sessions.length,
      locked: !planApproved || sessions.length === 0,
      lockReason: prepLockReason,
      meta: `${banksReadySessionsCount}/${sessions.length || 30}`,
    },
    {
      id: 'sessions',
      num: 6,
      label: 'Sessions',
      phase: 'Run',
      done: false,
      locked: activeCount === 0,
      lockReason: sessionsLockReason,
      meta: activeCount > 0 ? 'ready' : 'locked',
    },
    {
      id: 'attendance',
      num: 7,
      label: 'Class Attendance',
      phase: 'Run',
      done: false,
      locked: !planApproved || batches.length === 0,
      lockReason: batchPlanLockReason,
      meta: '>80% live',
    },
    {
      id: 'classroom',
      num: 8,
      label: 'Classroom',
      phase: 'Run',
      done: false,
      locked: !planApproved || batches.length === 0,
      lockReason: batchPlanLockReason,
      meta: batches.length > 0 ? `${batches.length} batches` : 'locked',
    },
    {
      id: 'instant',
      num: 9,
      label: 'Instant coding test',
      phase: 'Run',
      done: false,
      locked: false,
      meta: 'code',
    },
    {
      id: 'practice',
      num: 10,
      label: 'Practice',
      phase: 'Run',
      done: false,
      locked: false,
      meta: 'ungraded',
    },
    {
      id: 'assessments',
      num: 11,
      label: 'Assessments',
      phase: 'Run',
      done: false,
      locked: !planApproved || batches.length === 0,
      lockReason: batchPlanLockReason,
      meta: 'end-sem',
    },
    {
      id: 'reports',
      num: 12,
      label: 'Reports',
      phase: 'Complete',
      done: false,
      locked: !planApproved,
      lockReason: reportsLockReason,
      meta: '—',
    },
  ];

  const phases: Array<'Plan' | 'Prepare' | 'Run' | 'Complete'> = ['Plan', 'Prepare', 'Run', 'Complete'];

  const aiTotal = aiUsage?.total_cap ?? 0;
  const aiLeft = Math.max(0, aiTotal - (aiUsage?.total_used ?? 0));
  const aiDaily = aiUsage?.daily_cap ?? 0;
  const aiToday = aiUsage?.today_used ?? 0;
  const aiPct = usagePct(aiLeft, aiTotal);

  const actions = computeNextBestActions({
    planStatus: course.plan_status,
    coCount,
    rubricTotal,
    batchesCount: batches.length,
    sessionsCount: sessions.length,
    pickedSessionsCount,
    banksReadySessionsCount,
    activeSessionsCount: activeCount,
  });

  const today = todayIso();
  const todaySessions = sessions.filter((s) => s.scheduled_date === today);

  function goStep(stepId: FacultyStepId, query = '') {
    if (typeof window !== 'undefined' && window.innerWidth < 900) {
      setRailHidden(true);
    }
    navigate(`/faculty/c/${course.id}/${stepId}${query}`);
  }

  function handleAsk(e: FormEvent) {
    e.preventDefault();
    const res = parseAskCommand(cmd);
    setAskReply(res.reply);
    if (res.step) {
      const target = steps.find((s) => s.id === res.step);
      if (target && !target.locked) {
        const params = new URLSearchParams();
        if (res.sessionNumber) params.set('s', String(res.sessionNumber));
        if (res.inspectRoll) params.set('roll', res.inspectRoll);
        const qs = params.toString() ? `?${params.toString()}` : '';
        goStep(res.step, qs);
        setCmd('');
      }
    }
  }

  const meta = STEP_META[activeStep];

  return (
    <div className="console-wrap">
      <aside
        id="faculty-lifecycle-rail"
        className="console-rail dark-surface no-print"
        aria-label="Lab lifecycle"
        data-collapsed={railHidden ? 'true' : 'false'}
        aria-hidden={railHidden}
      >
        <div style={{ padding: '0 6px', display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ fontSize: 20, lineHeight: 1.2 }}>
              <Wordmark dark sub="Assist" />
            </div>
            <button
              type="button"
              className="btn field-sm faculty-rail-close"
              onClick={() => setRailHidden(true)}
              aria-label="Close steps panel"
              style={{ background: '#2C2B28', borderColor: '#4A4842', color: '#E8E6DF', padding: '0 8px' }}
            >
              Close
            </button>
          </div>
          <div style={{ fontSize: 11, color: '#A8A69E' }}>Faculty workspace</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 4 }}>
            <Link to="/faculty" style={{ fontSize: 12, color: '#CFCDC5' }}>
              ← Dashboard
            </Link>
            <Link to="/faculty/profile" style={{ fontSize: 12, color: '#CFCDC5' }}>
              My profile
            </Link>
          </div>
        </div>

        <div style={{ padding: 10, border: '1px solid #2C2B28', borderRadius: 6 }}>
          <div style={{ fontSize: 11, color: '#A8A69E' }}>Course</div>
          <div style={{ fontWeight: 600, color: '#FFFFFF' }}>
            {course.code} {course.title}
          </div>
          <div style={{ fontSize: 12, color: '#A8A69E' }}>
            {course.section} · Sem {course.semester} · {course.academic_year}
          </div>
          <div style={{ marginTop: 8, height: 4, background: '#2C2B28', borderRadius: 2 }}>
            <div
              style={{
                height: '100%',
                width: `${doneSteps * 20}%`,
                background: '#5FB3A1',
                borderRadius: 2,
              }}
            />
          </div>
          <div className="mono" style={{ marginTop: 6, fontSize: 11, color: '#A8A69E' }}>
            {doneSteps} of 5 setup steps done
          </div>
        </div>

        <nav style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {phases.map((phase) => (
            <div key={phase} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <div
                style={{
                  padding: '0 8px 4px',
                  fontSize: 11,
                  letterSpacing: 1,
                  textTransform: 'uppercase',
                  color: '#8F8D85',
                }}
              >
                {phase}
              </div>
              {steps
                .filter((s) => s.phase === phase)
                .map((s) => {
                  const isCurrent = s.id === activeStep;
                  return (
                    <div
                      key={s.id}
                      className="faculty-step-item"
                      data-locked={s.locked ? 'true' : 'false'}
                      title={s.locked ? s.lockReason : undefined}
                    >
                      <button
                        type="button"
                        disabled={s.locked}
                        aria-current={isCurrent ? 'step' : undefined}
                        aria-describedby={s.locked && s.lockReason ? `step-lock-${s.id}` : undefined}
                        onClick={() => goStep(s.id)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 10,
                          width: '100%',
                          minHeight: 36,
                          padding: '0 8px',
                          border: 0,
                          borderRadius: 5,
                          cursor: s.locked ? 'not-allowed' : 'pointer',
                          fontSize: 13,
                          background: isCurrent ? '#2C2B28' : 'transparent',
                          color: s.locked ? '#8A887E' : isCurrent ? '#FFFFFF' : '#CFCDC5',
                          fontWeight: isCurrent ? 600 : 400,
                        }}
                      >
                        <span
                          className="mono"
                          style={{
                            width: 18,
                            height: 18,
                            flex: 'none',
                            borderRadius: '50%',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            fontSize: 10,
                            fontWeight: 600,
                            background: s.done ? 'var(--teal)' : 'transparent',
                            border: `1px solid ${s.done ? 'var(--teal)' : s.locked ? '#3E3D39' : '#57554F'}`,
                            color: s.locked ? '#8A887E' : '#FFFFFF',
                          }}
                        >
                          {s.done ? '✓' : s.num}
                        </span>
                        <span style={{ flex: 1, textAlign: 'left' }}>{s.label}</span>
                        {s.locked ? (
                          <svg
                            width="11"
                            height="11"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            aria-hidden="true"
                            style={{ flex: 'none', opacity: 0.75 }}
                          >
                            <rect x="4" y="11" width="16" height="10" rx="2" />
                            <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                          </svg>
                        ) : null}
                        <span className="mono" style={{ fontSize: 11, color: s.locked ? '#8A887E' : '#A8A69E' }}>
                          {s.meta}
                        </span>
                      </button>
                      {s.locked && s.lockReason ? (
                        <div id={`step-lock-${s.id}`} role="tooltip" className="faculty-step-tooltip">
                          {s.lockReason}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
            </div>
          ))}
        </nav>

        <div
          style={{
            marginTop: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            padding: '12px 8px 0',
            fontSize: 12,
          }}
        >
          {isHod ? (
            <Link to="/hod" style={{ color: '#CFCDC5' }}>
              HOD console
            </Link>
          ) : null}
          <Link
            to={`/faculty/c/${course.id}/preview`}
            style={{ color: '#CFCDC5', textDecoration: 'underline', fontSize: 12 }}
          >
            Preview as student
          </Link>
          <button
            type="button"
            onClick={onSignOut}
            style={{
              alignSelf: 'flex-start',
              padding: 0,
              border: 0,
              background: 'transparent',
              color: '#CFCDC5',
              cursor: 'pointer',
              fontSize: 12,
              textDecoration: 'underline',
            }}
          >
            Sign out
          </button>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: '#8F8D85' }}>
            <span>by</span>
            <Elzeo dark />
          </div>
        </div>
      </aside>

      <div className="console-body">
        <header
          className="no-print"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: '8px 10px',
            padding: '10px 20px',
            borderBottom: '1px solid var(--border)',
            background: 'var(--surface-alt)',
          }}
        >
          <button
            type="button"
            className="btn field-sm"
            aria-expanded={!railHidden}
            aria-controls="faculty-lifecycle-rail"
            onClick={() => setRailHidden((v) => !v)}
          >
            {railHidden ? 'Show steps' : 'Hide steps'}
          </button>
          <form onSubmit={handleAsk} style={{ flex: '1 1 320px', display: 'flex', gap: 8 }}>
            <label htmlFor="ask-assist" style={{ position: 'absolute', left: -9999 }}>
              Ask Assist
            </label>
            <input
              id="ask-assist"
              className="field"
              value={cmd}
              onChange={(e) => setCmd(e.target.value)}
              placeholder="Ask Assist: open S13, batches, session plan, course setup…"
              style={{ flex: 1, minWidth: 0, height: 38 }}
            />
            <button type="submit" className="btn btn-primary" style={{ height: 38 }}>
              Ask
            </button>
          </form>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: '50%',
                background: todaySessions.length > 0 ? 'var(--assist)' : 'var(--faint)',
              }}
            />
            <span className="mono" style={{ color: 'var(--muted)' }}>
              {todaySessions.length > 0 ? `Today · S${todaySessions[0]!.n}` : 'No live lab'}
            </span>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 160 }}>
            <div className="mono" style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 11 }}>
              <span style={{ color: 'var(--muted)' }}>
                AI runs · {aiUsage?.tier ? (aiUsage.tier === 'elite' ? 'Elite' : 'Pro') : 'None'}
              </span>
              <span>
                {aiLeft} of {aiTotal} left
              </span>
            </div>
            <div style={{ height: 4, background: 'var(--border)', borderRadius: 2 }}>
              <div
                style={{
                  height: '100%',
                  width: `${aiPct}%`,
                  background: aiDaily > 0 && aiToday >= aiDaily ? 'var(--assist)' : 'var(--teal)',
                  borderRadius: 2,
                }}
              />
            </div>
            <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
              today {aiToday}/{aiDaily} used
            </div>
          </div>

          <ThemeToggle />
          <button
            type="button"
            className="btn field-sm"
            aria-expanded={!assistHidden}
            aria-controls="faculty-assist-rail"
            onClick={() => setAssistHidden((v) => !v)}
          >
            {assistHidden ? 'Show Assist' : 'Hide Assist'}
          </button>
          <NotificationBell variant="light" />
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>{facultyName}</div>
          <TopbarClock />
        </header>

        {askReply ? (
          <div style={{ padding: '10px 24px 0' }}>
            <Banner tone="info">
              <strong>Assist:</strong> {askReply}
            </Banner>
          </div>
        ) : null}

        <div className="faculty-workspace-grid">
          <main className="faculty-workspace-main">
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
              <div>
                <div className="page-kicker">{meta.kicker}</div>
                <h1 className="page-title">{meta.title}</h1>
              </div>
              <div style={{ fontSize: 13, color: 'var(--muted)', maxWidth: 480 }}>{meta.lead}</div>
            </div>
            {children}
          </main>

          <aside
            id="faculty-assist-rail"
            aria-label="Assist"
            className="no-print faculty-assist-rail"
            data-collapsed={assistHidden ? 'true' : 'false'}
            aria-hidden={assistHidden}
          >
            <div className="card">
              <div className="card-head">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="#C2410C"
                    strokeWidth="2"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M6 18l2.5-2.5M15.5 8.5L18 6" />
                  </svg>
                  <strong style={{ fontSize: 14 }}>Next best actions</strong>
                </div>
                <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                  {actions.length} suggested
                </span>
              </div>
              {actions.length === 0 ? (
                <div className="card-body" style={{ fontSize: 12, color: 'var(--muted)' }}>
                  All setup steps are complete.
                </div>
              ) : (
                actions.map((ac) => (
                  <div
                    key={ac.id}
                    style={{
                      padding: '12px 16px',
                      borderTop: '1px solid var(--border-soft)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <div style={{ fontWeight: 600, fontSize: 13 }}>{ac.title}</div>
                    <div style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.45 }}>{ac.why}</div>
                    <div>
                      <button type="button" className="btn btn-teal field-sm" onClick={() => goStep(ac.step)}>
                        {ac.cta}
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div
              className="dark-surface"
              style={{
                background: 'var(--rail)',
                color: '#E8E6DF',
                borderRadius: 6,
                padding: '14px 16px',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ fontSize: 11, letterSpacing: 1, textTransform: 'uppercase', color: '#A8A69E' }}>
                Today · {today}
              </div>
              {todaySessions.length === 0 ? (
                <div style={{ fontSize: 13, color: '#CFCDC5' }}>No labs scheduled today.</div>
              ) : (
                todaySessions.map((s) => (
                  <div key={s.id} className="mono" style={{ fontSize: 13 }}>
                    S{s.n} · {s.topic}
                  </div>
                ))
              )}
            </div>
          </aside>
        </div>
        <AppFooter className="no-print" />
      </div>
    </div>
  );
}
