import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ExamDeviceGate } from '../../../components/ExamDeviceGate';
import { ProctorBar } from '../../../components/ProctorBar';
import { QuestionTimer } from '../../../components/QuestionTimer';
import { SecureCheckPanel } from '../../../components/SecureCheckPanel';
import { Banner, Card, Chip, ErrorNote, ErrorState, Skeleton } from '../../../components/ui';
import { Workbench, type WorkbenchHandle, type WorkbenchQuestion } from '../../../components/Workbench';
import { errorMessage } from '../../../lib/errors';
import {
  computeClockOffsetMs,
  deriveInstantProgress,
  type ServerInstantProgress,
} from '../../../lib/logic/instantProgress';
import { clearLegacyInstantTimers } from '../../../lib/safeStorage';
import {
  defaultProctorConfig,
  resolveEffectiveRules,
  type ProctorConfig,
} from '../../../lib/logic/proctor';
import type { SupportedLang } from '../../../lib/logic/starters';
import { useProctorEngine } from '../../../lib/proctor-engine';
import { requestEntireScreenShare, requestExamFullscreen, stopProctorStreams } from '../../../lib/proctor-runtime';
import { queryClient, studentQueryKeys } from '../../../lib/queryClient';
import { rpc, supabase } from '../../../lib/supabase';

interface InstantPretestQuestion {
  id: string;
  stem: string;
  options: string[];
}

interface InstantAttemptPayload {
  attempt_id: string;
  test_id: string;
  test_code: string;
  topic: string;
  total_marks: number;
  allowed_langs: SupportedLang[];
  prn: string;
  student_name: string;
  submitted_at: string | null;
  cheating_marked?: boolean;
  ended_reason?: string | null;
  warning_count?: number;
  integrity_score?: number;
  total_score: number;
  pretest_count?: number;
  pretest_marks?: number;
  pretest_score?: number;
  pretest_answers?: Record<string, number>;
  pretest_questions?: InstantPretestQuestion[];
  final_score?: number;
  attendance_status?: string | null;
  same_duration_per_q?: boolean;
  total_duration_minutes?: number;
  question_durations?: number[];
  started_at?: string;
  server_now?: string;
  deadline?: string;
  remaining_seconds?: number;
  progress?: ServerInstantProgress;
  pretest_draft?: Record<string, number>;
  proctor_config?: Partial<ProctorConfig>;
  answers: Record<string, { lang?: SupportedLang; code?: string }>;
  questions: Array<{
    id: string;
    title: string;
    statement: string;
    input_spec?: string;
    output_spec?: string;
    constraints?: string;
    sample_input?: string;
    sample_output?: string;
    difficulty: 'easy' | 'medium' | 'hard';
    marks: number;
    co_code: string;
    visible_tests: Array<{ input: string; expected: string }>;
    hidden_count: number;
  }>;
}

async function retryRpc<T>(name: string, params: Record<string, unknown>, attempts = 3): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await rpc<T>(name, params);
    } catch (e) {
      lastErr = e;
      if (i < attempts - 1) {
        await new Promise((r) => window.setTimeout(r, 300 * (i + 1)));
      }
    }
  }
  throw lastErr;
}

export function StudentInstantTestPage() {
  const { attemptId = '' } = useParams<{ attemptId: string }>();
  const navigate = useNavigate();
  const [payload, setPayload] = useState<InstantAttemptPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [preChoices, setPreChoices] = useState<Record<string, number>>({});
  const [busyPre, setBusyPre] = useState(false);
  const [preMsg, setPreMsg] = useState<string | null>(null);
  const [proctorConfig, setProctorConfig] = useState<ProctorConfig>(() => defaultProctorConfig(2));
  const [secureChecked, setSecureChecked] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [holdRule, setHoldRule] = useState<{ ruleId: string; msg: string } | null>(null);
  const [holdCheckMsg, setHoldCheckMsg] = useState<string | null>(null);
  const [connectionLost, setConnectionLost] = useState(false);
  const [isOffline, setIsOffline] = useState(() => (typeof navigator !== 'undefined' ? !navigator.onLine : false));
  const [submitFailedMsg, setSubmitFailedMsg] = useState<string | null>(null);
  const [showExitConfirm, setShowExitConfirm] = useState(false);
  const [exitBusy, setExitBusy] = useState(false);
  const [confirmPreSubmit, setConfirmPreSubmit] = useState(false);
  const [secondTabBlocked, setSecondTabBlocked] = useState(false);
  const [autoSubmittedMsg, setAutoSubmittedMsg] = useState<string | null>(null);
  const [warningCount, setWarningCount] = useState(0);
  const [integrityScore, setIntegrityScore] = useState(100);
  const [faceCount, setFaceCount] = useState(1);
  const [pStatus, setPStatus] = useState({
    cameraOk: true,
    micOk: true,
    screenOk: true,
    fullscreenOk: true,
  });
  const [activeIdx, setActiveIdx] = useState(0);
  const [unlockedUpTo, setUnlockedUpTo] = useState(0);
  const [lockedIndices, setLockedIndices] = useState<Set<number>>(() => new Set());
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [disclaimerBreach, setDisclaimerBreach] = useState<{ ruleId: string; msg: string } | null>(null);
  const workbenchRef = useRef<WorkbenchHandle>(null);
  const clockOffsetRef = useRef(0);
  const finishingRef = useRef(false);
  const lastSeenWarningRef = useRef(0);
  const payloadRef = useRef<InstantAttemptPayload | null>(null);
  const [consentChecked, setConsentChecked] = useState(false);

  const [cheatingTerminated, setCheatingTerminated] = useState(false);
  const [terminationReason, setTerminationReason] = useState('');

  const loadAttempt = useCallback(async () => {
    if (!attemptId) return;
    const { data, error } = await supabase.rpc('student_get_instant_attempt', {
      p_attempt_id: attemptId,
    });
    if (error || !data) {
      setErr(errorMessage(error?.message ?? 'not_found'));
      setLoading(false);
      return;
    }
    const p = data as InstantAttemptPayload;
    payloadRef.current = p;
    setPayload(p);

    const offset = computeClockOffsetMs(p.server_now);
    clockOffsetRef.current = offset;
    setClockOffsetMs(offset);
    const snap = deriveInstantProgress(p.progress, p.deadline, p.questions.length, offset);
    setActiveIdx(snap.activeIdx);
    setUnlockedUpTo(snap.activeIdx);
    setLockedIndices(snap.lockedIndices);
    if (typeof p.warning_count === 'number') {
      setWarningCount(p.warning_count);
      lastSeenWarningRef.current = p.warning_count;
    }
    if (typeof p.integrity_score === 'number') {
      setIntegrityScore(p.integrity_score);
    }

    if (p.proctor_config) {
      setProctorConfig((prev) => ({ ...prev, ...p.proctor_config }));
    }
    if (
      p.pretest_draft &&
      Object.keys(p.pretest_draft).length > 0 &&
      Object.keys(p.pretest_answers ?? {}).length === 0
    ) {
      setPreChoices((prev) => (Object.keys(prev).length === 0 ? p.pretest_draft! : prev));
    }

    // If faculty already terminated for cheating before the page loaded, show immediately
    if (p.cheating_marked) {
      stopProctorStreams();
      setTerminationReason(p.ended_reason ?? 'Terminated by faculty for misconduct.');
      setCheatingTerminated(true);
      setLoading(false);
      return;
    }
    setLoading(false);
  }, [attemptId]);

  useProctorEngine({
    enabled: secureChecked && Boolean(payload?.attempt_id) && !secondTabBlocked,
    assessmentType: 'instant',
    attemptId: payload?.attempt_id ?? '',
    config: proctorConfig,
    callbacks: {
      onToast: (ruleId, msg) => {
        setToastMsg(`${ruleId}: ${msg}`);
        window.setTimeout(() => setToastMsg(null), 5000);
      },
      onModal: (ruleId, msg) => {
        setConsentChecked(false);
        setDisclaimerBreach({ ruleId, msg });
      },
      onHold: (ruleId, msg) => {
        setHoldCheckMsg(null);
        setHoldRule(ruleId ? { ruleId, msg } : null);
      },
      onSecondTabBlocked: () => setSecondTabBlocked(true),
      onServerUpdate: (st) => {
        setWarningCount(st.warningCount);
        setIntegrityScore(st.integrityScore);
        if (!st.activeHoldRule) setHoldRule(null);
        if (st.warningCount > lastSeenWarningRef.current) {
          lastSeenWarningRef.current = st.warningCount;
          if (st.warningCount === 1 && !st.autoSubmitted) {
            setConsentChecked(false);
            setDisclaimerBreach({
              ruleId: 'PROCTOR-WARN-1',
              msg: 'First malpractice warning detected.',
            });
          }
        }
        if (st.autoSubmitted) {
          stopProctorStreams();
          void (async () => {
            const attId = payloadRef.current?.attempt_id ?? '';
            if (!attId) return;
            for (let attempt = 0; attempt < 3; attempt += 1) {
              try {
                await rpc('student_submit_instant_test', { p_attempt_id: attId });
                setSubmitFailedMsg(null);
                setAutoSubmittedMsg(
                  'Your instant coding test was automatically submitted after a 2nd consecutive malpractice breach. Only your faculty can reset it (up to 2 times).',
                );
                return;
              } catch {
                if (attempt < 2) {
                  await new Promise((r) => window.setTimeout(r, 400 * (attempt + 1)));
                }
              }
            }
            setSubmitFailedMsg('Not submitted yet. Check your connection and retry.');
          })();
        }
      },
      onFaceCountChange: setFaceCount,
      onStatusChange: setPStatus,
      onConnectionChange: setConnectionLost,
    },
  });

  useEffect(() => {
    const t = setTimeout(() => {
      void loadAttempt();
    }, 0);
    return () => clearTimeout(t);
  }, [loadAttempt]);

  // Realtime: watch for faculty terminating this attempt for cheating.
  // The DB sets cheating_marked=true and submitted_at on the attempt row.
  useEffect(() => {
    if (!attemptId) return;
    const channel = supabase
      .channel(`attempt-cheat-watch-${attemptId}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'instant_test_attempts',
          filter: `id=eq.${attemptId}`,
        },
        (payload) => {
          const row = payload.new as { cheating_marked?: boolean; ended_reason?: string };
          if (row.cheating_marked) {
            stopProctorStreams();
            setTerminationReason(row.ended_reason ?? 'Terminated by faculty for misconduct.');
            setCheatingTerminated(true);
          }
        },
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [attemptId]);

  // Realtime + visible-tab poll: auto-advance attendance gate when faculty marks student present
  useEffect(() => {
    const testId = payload?.test_id;
    if (!testId || payload?.attendance_status === 'present') return;
    const channel = supabase
      .channel(`attempt-attendance-watch-${testId}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'instant_test_participants',
          filter: `test_id=eq.${testId}`,
        },
        (ev) => {
          const row = ev.new as { attendance_status?: string };
          if (row.attendance_status === 'present') {
            setToastMsg('Attendance confirmed!');
            window.setTimeout(() => setToastMsg(null), 4000);
            void loadAttempt();
          }
        },
      )
      .subscribe();

    const pollId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadAttempt();
      }
    }, 10_000);

    return () => {
      window.clearInterval(pollId);
      void supabase.removeChannel(channel);
    };
  }, [payload?.test_id, payload?.attendance_status, loadAttempt]);

  const retrySubmitWholeTest = useCallback(async () => {
    const p = payloadRef.current;
    if (!p) return;
    try {
      await workbenchRef.current?.flushDraft();
      await retryRpc('student_submit_instant_test', { p_attempt_id: p.attempt_id });
      setSubmitFailedMsg(null);
      stopProctorStreams();
      void queryClient.invalidateQueries({ queryKey: studentQueryKeys.all });
      setAutoSubmittedMsg('Assessment submitted.');
    } catch {
      setSubmitFailedMsg('Not submitted yet. Check your connection and retry.');
    }
  }, []);

  const finishQuestion = useCallback(
    async (idxToFinish: number, reason: 'manual' | 'timeout' | 'warning') => {
      const p = payloadRef.current;
      if (!p || finishingRef.current) return;
      const targetQ = p.questions.at(idxToFinish);
      if (!targetQ) return;

      finishingRef.current = true;
      try {
        if (reason !== 'manual') {
          await workbenchRef.current?.submitQuestionById(targetQ.id, false);
        }
        try {
          await retryRpc('student_lock_instant_question', {
            p_attempt_id: p.attempt_id,
            p_idx: idxToFinish,
            p_reason: reason,
          });
        } catch {
          // If already locked or closed, proceed to check/submit
        }

        const isLast = idxToFinish >= p.questions.length - 1;
        if (isLast && (reason === 'timeout' || reason === 'manual')) {
          try {
            await retryRpc('student_submit_instant_test', { p_attempt_id: p.attempt_id });
            setSubmitFailedMsg(null);
            stopProctorStreams();
            void queryClient.invalidateQueries({ queryKey: studentQueryKeys.all });
            setAutoSubmittedMsg(
              reason === 'timeout'
                ? 'Time expired. Assessment closed.'
                : 'All questions completed and submitted.',
            );
          } catch {
            setSubmitFailedMsg('Not submitted yet. Check your connection and retry.');
            setLockedIndices((prev) => new Set(prev).add(idxToFinish));
          }
        } else {
          await loadAttempt();
        }
      } finally {
        finishingRef.current = false;
      }
    },
    [loadAttempt],
  );

  // Offline / online detection
  useEffect(() => {
    const onOffline = () => setIsOffline(true);
    const onOnline = () => setIsOffline(false);
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, []);

  // Debounced pre-test MCQ draft persistence
  useEffect(() => {
    if (!payload || payload.submitted_at) return;
    if (Object.keys(payload.pretest_answers ?? {}).length > 0) return;
    if (Object.keys(preChoices).length === 0) return;
    const t = window.setTimeout(() => {
      void rpc('student_save_instant_pretest_draft', {
        p_attempt_id: payload.attempt_id,
        p_draft: preChoices,
      }).catch(() => {});
    }, 1000);
    return () => window.clearTimeout(t);
  }, [payload, preChoices]);

  // Clean up any legacy client-side question timer keys
  useEffect(() => {
    clearLegacyInstantTimers();
  }, []);

  // Re-sync server clock offset and progress when tab becomes visible
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'visible' && payloadRef.current && !payloadRef.current.submitted_at) {
        void loadAttempt();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [loadAttempt]);

  const activeIdxRef = useRef(activeIdx);
  useEffect(() => {
    activeIdxRef.current = activeIdx;
  }, [activeIdx]);
  const handleTimerTimeout = useCallback(() => {
    if (!finishingRef.current) {
      void finishQuestion(activeIdxRef.current, 'timeout');
    }
  }, [finishQuestion]);

  const handleSaveDraft = useCallback(async (questionId: string, lang: SupportedLang, code: string) => {
    const attId = payloadRef.current?.attempt_id;
    if (!attId) return;
    await rpc('student_save_instant_draft', {
      p_attempt_id: attId,
      p_question_id: questionId,
      p_lang: lang,
      p_code: code,
    });
  }, []);

  const handleQuestionSubmitted = useCallback(
    (_qId: string, idx: number) => {
      void finishQuestion(idx, 'manual');
    },
    [finishQuestion],
  );

  const handleExitClick = useCallback(() => setShowExitConfirm(true), []);

  const workbenchQuestions: WorkbenchQuestion[] = useMemo(
    () =>
      (payload?.questions ?? []).map((q) => ({
        question: {
          id: q.id,
          institution_id: '',
          course_id: '',
          kind: 'endsem',
          session_id: null,
          assessment_id: null,
          co_code: q.co_code || 'CO1',
          difficulty: q.difficulty,
          title: q.title,
          statement:
            q.sample_input || q.sample_output
              ? `${q.statement}\n\nSample Input:\n${q.sample_input ?? ''}\n\nSample Output:\n${q.sample_output ?? ''}`
              : q.statement,
          input_spec: q.input_spec ?? '',
          output_spec: q.output_spec ?? '',
          constraints: q.constraints ?? '',
          starter_code: {},
          status: 'approved',
          source: 'faculty',
          valid: true,
          validation_note: null,
          created_by: null,
          created_at: '',
        },
        visibleTests: q.visible_tests.map((tc, i) => ({
          id: `${q.id}-v-${i}`,
          institution_id: '',
          question_id: q.id,
          hidden: false,
          ord: i + 1,
          input: tc.input,
          expected: tc.expected,
          marks: 0,
        })),
        hiddenCount: q.hidden_count,
      })),
    [payload?.questions],
  );

  const initialDrafts = useMemo(() => {
    const m = new Map<string, string>();
    for (const [qid, ans] of Object.entries(payload?.answers ?? {})) {
      if (ans.code && ans.lang) {
        m.set(`${qid}:${ans.lang}`, ans.code);
      }
    }
    return m;
  }, [payload?.answers]);

  const emptySubmissions = useMemo(() => [], []);

  if (loading) {
    return (
      <main className="st-main-narrow">
        <Skeleton variant="card" rows={2} label="Loading instant coding assessment…" />
      </main>
    );
  }

  if (err || !payload) {
    return (
      <main className="st-main-narrow">
        <ErrorState message={err || 'Assessment not found.'} onRetry={() => void loadAttempt()} />
      </main>
    );
  }

  const preQs = payload.pretest_questions ?? [];
  const hasPretest = (payload.pretest_count ?? 0) > 0 && preQs.length > 0;
  const preSubmitted = Object.keys(payload.pretest_answers ?? {}).length > 0;

  async function submitPretest() {
    if (!payload) return;
    setBusyPre(true);
    setPreMsg(null);
    try {
      const score = await rpc<number>('student_submit_instant_pretest', {
        p_attempt_id: payload.attempt_id,
        p_answers: preChoices,
      });
      setPreMsg(`Pre-test submitted: ${score} / ${payload.pretest_marks ?? 0} marks.`);
      await loadAttempt();
    } catch (e) {
      setPreMsg(errorMessage(e));
    } finally {
      setBusyPre(false);
    }
  }

  const effective = resolveEffectiveRules(proctorConfig);

  if (secondTabBlocked) {
    return (
      <main className="st-main-narrow">
        <ErrorNote message="BL-11: This assessment is already open in another tab." />
      </main>
    );
  }

  if (autoSubmittedMsg || payload.submitted_at) {
    return (
      <main className="st-main-narrow st-stack-md">
        <Card title={`${payload.topic} (${payload.test_code})`}>
          <Banner tone={autoSubmittedMsg ? 'err' : 'ok'}>
            {autoSubmittedMsg || 'This assessment has been submitted.'}
          </Banner>
          <div className="st-mt-8">
            <button type="button" className="btn btn-primary" onClick={() => navigate('/student')}>
              Back to student home
            </button>
          </div>
        </Card>
      </main>
    );
  }

  // Faculty-terminated for cheating — full-screen takeover, score = 0
  if (cheatingTerminated) {
    return (
      <main className="st-terminated-backdrop">
        <div className="st-terminated-card">
          <div className="st-gap-10">
            <span aria-hidden="true" className="st-terminated-dot" />
            <h1 className="st-terminated-title">
              Assessment terminated
            </h1>
          </div>
          <p className="st-terminated-body">
            {terminationReason || 'Your test has been terminated by your faculty for misconduct.'}
          </p>
          <div className="st-terminated-box">
            Your score for this test has been recorded as 0.
          </div>
          <p className="st-terminated-foot">
            All work has been saved. Contact your faculty if you believe this was in error.
          </p>
          <button
            type="button"
            className="btn btn-primary st-self-start"
            onClick={() => navigate('/student')}
          >
            Return to home
          </button>
        </div>
      </main>
    );
  }

  // Attendance gate — questions must NOT be shown unless attendance is confirmed
  if (payload.attendance_status !== 'present') {
    return (
      <main className="st-main-narrow">
        <Card title={`${payload.topic} (${payload.test_code})`}>
          <div className="st-stack-md">
            <Banner tone="info">
              Your attendance has not been marked for this test. Contact your faculty to proceed. This page updates automatically once marked present.
            </Banner>
            <div>
              <button type="button" className="btn" onClick={() => void loadAttempt()}>
                Refresh status
              </button>
            </div>
          </div>
        </Card>
      </main>
    );
  }

  if (!secureChecked) {
    return (
      <ExamDeviceGate required={proctorConfig.level > 0}>
        <main style={{ maxWidth: 680, margin: '40px auto', padding: '0 16px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <h1 style={{ fontSize: 18, fontWeight: 700 }}>{payload.topic} ({payload.test_code})</h1>
        <SecureCheckPanel
          config={proctorConfig}
          onReadyToStart={async (record) => {
            await rpc('student_save_proctor_start', {
              p_assessment_type: 'instant',
              p_attempt_id: payload.attempt_id,
              p_start_record: record,
            });
            setSecureChecked(true);
          }}
        />
      </main>
      </ExamDeviceGate>
    );
  }

  return (
    <div className="st-stack-md">
      <ProctorBar
        cameraRequired={effective.cameraRequired}
        micRequired={effective.micRequired}
        screenShareRequired={effective.screenShareRequired}
        cameraOk={pStatus.cameraOk}
        micOk={pStatus.micOk}
        screenOk={pStatus.screenOk}
        fullscreenOk={pStatus.fullscreenOk}
        faceCount={faceCount}
        warningCount={warningCount}
        integrityScore={integrityScore}
        connectionLost={connectionLost}
      />

      {isOffline ? (
        <div role="status" className="st-banner-err">
          You are offline. Code edits are backed up locally and will sync when reconnected.
        </div>
      ) : null}

      {submitFailedMsg ? (
        <div role="alert" className="st-banner-err" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <span>{submitFailedMsg}</span>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void retrySubmitWholeTest()}
          >
            Retry
          </button>
        </div>
      ) : null}

      {showExitConfirm ? (
        <div role="alertdialog" aria-modal="true" className="st-disclaimer-backdrop">
          <div className="st-disclaimer-card">
            <h3 className="st-disclaimer-title">Submit test and exit?</h3>
            <p className="st-p-modal">
              You cannot re-enter after submitting. Any unsaved code will be flushed before final submission.
            </p>
            <div className="st-hold-actions">
              <button
                type="button"
                className="btn"
                disabled={exitBusy}
                onClick={() => setShowExitConfirm(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={exitBusy}
                onClick={async () => {
                  setExitBusy(true);
                  try {
                    await workbenchRef.current?.flushDraft();
                    await retryRpc('student_submit_instant_test', { p_attempt_id: payload.attempt_id });
                    setSubmitFailedMsg(null);
                    setShowExitConfirm(false);
                    void queryClient.invalidateQueries({ queryKey: studentQueryKeys.all });
                    stopProctorStreams();
                    navigate('/student');
                  } catch {
                    setShowExitConfirm(false);
                    setSubmitFailedMsg('Not submitted yet. Check your connection and retry.');
                  } finally {
                    setExitBusy(false);
                  }
                }}
              >
                {exitBusy ? 'Submitting…' : 'Submit test and exit'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {toastMsg ? (
        <div role="status" className="st-toast-warn">
          {toastMsg}
        </div>
      ) : null}

      {disclaimerBreach ? (
        <div role="alertdialog" className="st-disclaimer-backdrop">
          <div className="st-disclaimer-card">
            <h3 className="st-disclaimer-title">
              Malpractice Warning ({disclaimerBreach.ruleId})
            </h3>
            <p className="st-p-modal">
              {disclaimerBreach.msg} Your current question will be auto-submitted and the next question will load.
            </p>
            <div className="st-banner-err st-text-sm st-mb-12">
              <strong>Disclaimer — Do NOT do any of the following:</strong>
              <ul >
                <li>Do not switch browser tabs, windows, or minimize fullscreen.</li>
                <li>Do not copy, paste, or open Developer Tools.</li>
                <li>Do not turn off your camera, microphone, or entire-screen share.</li>
                <li>Ensure no second person or face appears in the frame.</li>
              </ul>
              <div className="st-disclaimer-warn">
                A 2nd consecutive malpractice event will automatically submit your entire exam immediately (only faculty can reset up to 2 times).
              </div>
            </div>
            <label className="st-consent-label">
              <input
                type="checkbox"
                checked={consentChecked}
                onChange={(e) => setConsentChecked(e.target.checked)}
              />
              <span>I have read the disclaimer and consent to continue without further violations.</span>
            </label>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!consentChecked}
              onClick={() => {
                setDisclaimerBreach(null);
                void finishQuestion(activeIdx, 'warning');
              }}
            >
              Give consent & load next question
            </button>
          </div>
        </div>
      ) : null}

      {holdRule ? (
        <div role="alertdialog" className="st-hold-backdrop">
          <div className="st-hold-card">
            <h2 className="st-h3-modal">Assessment paused ({holdRule.ruleId})</h2>
            <p className="st-p-hold">{holdRule.msg} Answers are locked until restored; timer keeps running.</p>
            {(effective.cameraRequired || effective.micRequired) ? (
              <p className="st-text-sm" style={{ color: 'var(--muted)' }}>
                If camera or microphone was blocked, click the camera/lock icon in your browser address bar to allow access, then click Re-check.
              </p>
            ) : null}
            {holdCheckMsg ? <Banner tone="err">{holdCheckMsg}</Banner> : null}
            <div className="st-hold-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={async () => {
                  const ok = await requestExamFullscreen();
                  if (ok && holdRule.ruleId === 'BL-01') setHoldRule(null);
                }}
              >
                Return to fullscreen
              </button>
              {effective.cameraRequired || effective.micRequired ? (
                <button
                  type="button"
                  className="btn"
                  onClick={async () => {
                    setHoldCheckMsg(null);
                    try {
                      const stream = await navigator.mediaDevices.getUserMedia({
                        video: effective.cameraRequired,
                        audio: effective.micRequired,
                      });
                      stream.getTracks().forEach((t) => t.stop());
                      setPStatus((prev) => ({
                        ...prev,
                        cameraOk: effective.cameraRequired ? true : prev.cameraOk,
                        micOk: effective.micRequired ? true : prev.micOk,
                      }));
                      setHoldRule(null);
                    } catch {
                      setHoldCheckMsg('Camera or microphone is still blocked. Allow access in your browser site settings and try again.');
                    }
                  }}
                >
                  Re-check camera and microphone
                </button>
              ) : null}
              {effective.screenShareRequired ? (
                <button
                  type="button"
                  className="btn"
                  onClick={async () => {
                    const res = await requestEntireScreenShare();
                    if (res.entireScreen && (holdRule.ruleId === 'BL-12' || holdRule.ruleId === 'SC-03')) {
                      setHoldRule(null);
                    }
                  }}
                >
                  Share entire screen
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
      {hasPretest ? (
        <div className="st-pad-top-12">
          <Card
            title={`Pre-test MCQs (${payload.pretest_marks ?? 0} marks)`}
            actions={
              <Chip tone={preSubmitted ? 'good' : 'warn'}>
                {preSubmitted
                  ? `Score: ${payload.pretest_score ?? 0}/${payload.pretest_marks ?? 0}`
                  : `${preQs.length} questions`}
              </Chip>
            }
          >
            <div className="st-stack-md">
              {preMsg ? <Banner tone="ok">{preMsg}</Banner> : null}
              {preQs.map((pq, idx) => (
                <div key={pq.id} className="st-text-13">
                  <div className="st-q-stem">
                    Q{idx + 1}. {pq.stem}
                  </div>
                  <div className="st-pre-opts">
                    {pq.options.map((opt, oi) => {
                      const chosen = preSubmitted
                        ? Number((payload.pretest_answers ?? {})[pq.id]) === oi
                        : preChoices[pq.id] === oi;
                      return (
                        <label
                          key={oi}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                            cursor: preSubmitted ? 'default' : 'pointer',
                          }}
                        >
                          <input
                            type="radio"
                            name={`pre-${pq.id}`}
                            disabled={preSubmitted || busyPre}
                            checked={chosen}
                            onChange={() => setPreChoices((prev) => ({ ...prev, [pq.id]: oi }))}
                          />
                          <span>{opt}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              ))}
              {!preSubmitted ? (
                confirmPreSubmit ? (
                  <div className="st-hold-actions">
                    <span className="st-text-sm">Submit pre-test answers? You cannot change them afterward.</span>
                    <button
                      type="button"
                      className="btn"
                      disabled={busyPre}
                      onClick={() => setConfirmPreSubmit(false)}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busyPre}
                      onClick={() => {
                        setConfirmPreSubmit(false);
                        void submitPretest();
                      }}
                    >
                      {busyPre ? 'Submitting…' : 'Confirm submit pre-test'}
                    </button>
                  </div>
                ) : (
                  <div>
                    <button
                      type="button"
                      className="btn btn-primary field-sm"
                      disabled={busyPre || Object.keys(preChoices).length < preQs.length}
                      onClick={() => setConfirmPreSubmit(true)}
                    >
                      {busyPre ? 'Submitting…' : 'Submit pre-test'}
                    </button>
                  </div>
                )
              ) : null}
            </div>
          </Card>
        </div>
      ) : null}
      <Workbench
        workbenchRef={workbenchRef}
        mode="lab"
        runContext="instant"
        paperId={payload.attempt_id}
        title={`${payload.topic} (${payload.test_code}) · PRN ${payload.prn} · ${payload.student_name}`}
        allowedLangs={payload.allowed_langs}
        questions={workbenchQuestions}
        initialDrafts={initialDrafts}
        initialSubmissions={emptySubmissions}
        sequentialLock
        activeIdx={activeIdx}
        onActiveIdxChange={setActiveIdx}
        unlockedUpTo={unlockedUpTo}
        lockedIndices={lockedIndices}
        timerSlot={
          <QuestionTimer
            questionDeadlineIso={
              payload.progress?.question_deadline ??
              payload.progress?.deadlines?.[String(activeIdx)] ??
              payload.deadline ??
              null
            }
            totalDeadlineIso={payload.deadline ?? null}
            clockOffsetMs={clockOffsetMs}
            locked={lockedIndices.has(activeIdx)}
            paused={Boolean(payload.submitted_at || autoSubmittedMsg)}
            onTimeout={handleTimerTimeout}
          />
        }
        onQuestionSubmitted={handleQuestionSubmitted}
        sessionEndsLabel={`Score: ${payload.final_score ?? payload.total_score}/${payload.total_marks}`}
        onSaveDraft={handleSaveDraft}
        onRunCompleted={loadAttempt}
        exitLabel="Submit test and exit"
        onExit={handleExitClick}
      />
    </div>
  );
}
