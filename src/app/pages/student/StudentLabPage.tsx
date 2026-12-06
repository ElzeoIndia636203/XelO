import { useEffect, useState } from 'react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ErrorState, Skeleton } from '../../../components/ui';
import { Workbench, type WorkbenchQuestion } from '../../../components/Workbench';
import { todayIso } from '../../../lib/format';
import { enterFullscreen, exitFullscreen } from '../../../lib/fullscreen';
import { useLoad } from '../../../lib/hooks';
import type { SupportedLang } from '../../../lib/logic/starters';
import { queryClient, studentQueryKeys } from '../../../lib/queryClient';
import { useSession } from '../../../lib/session';
import { fetchAll, rpc, supabase } from '../../../lib/supabase';
import { useTabLock } from '../../../lib/useTabLock';
import type {
  Course,
  DraftRow,
  Enrollment,
  NotificationRow,
  QuestionRow,
  SessionQuestionRow,
  SessionRow,
  SubmissionRow,
  TestAttemptRow,
  TestCaseRow,
} from '../../../lib/types';

function secondsUntilIstMidnight(): number {
  const nowMs = Date.now();
  const istOffsetMs = 330 * 60 * 1000;
  const istNow = new Date(nowMs + istOffsetMs);
  const istMidnight =
    Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate(), 23, 59, 59) -
    istOffsetMs;
  return Math.max(0, Math.floor((istMidnight - nowMs) / 1000));
}

function formatHms(totalSec: number): string {
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function StudentLabPage() {
  const { sessionId: paramSessionId } = useParams<{ sessionId?: string }>();
  const [searchParams] = useSearchParams();
  const skipPre = searchParams.get('skipPre') === '1';
  const navigate = useNavigate();
  const { profile } = useSession();
  const [liveHints, setLiveHints] = useState<NotificationRow[]>([]);
  const [secLeft, setSecLeft] = useState<number>(secondsUntilIstMidnight);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(() =>
    typeof document !== 'undefined' ? Boolean(document.fullscreenElement) : false,
  );
  const { duplicateTabOpen, takeOverTab } = useTabLock(`lab:${paramSessionId || 'active'}`);

  useEffect(() => {
    enterFullscreen();
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    const id = setInterval(() => {
      setSecLeft(secondsUntilIstMidnight());
    }, 1000);
    return () => clearInterval(id);
  }, []);

  const { data, loading, error, reload } = useLoad(async () => {
    const uid = profile?.id ?? '';
    let targetSessionId = paramSessionId ?? '';

    if (!targetSessionId) {
      const enrs = await fetchAll<Enrollment>((from, to) =>
        supabase.from('enrollments').select('*').eq('student_id', uid).range(from, to),
      );
      const courseIds = enrs.map((e) => e.course_id);
      if (courseIds.length === 0) throw new Error('not_found');
      const sessions = await fetchAll<SessionRow>((from, to) =>
        supabase.from('sessions').select('*').in('course_id', courseIds).in('status', ['active', 'conducted']).order('n').range(from, to),
      );
      const today = todayIso();
      const picked = sessions.find((s) => s.scheduled_date === today) ?? sessions[0];
      if (!picked) throw new Error('not_found');
      targetSessionId = picked.id;
    }

    // Record student lab check-in
    await rpc('lab_checkin', { p_session_id: targetSessionId }).catch(() => null);

    const { data: sess, error: sessErr } = await supabase
      .from('sessions')
      .select('*')
      .eq('id', targetSessionId)
      .single<SessionRow>();
    if (sessErr || !sess) throw new Error(sessErr?.message ?? 'not_found');

    const [courseRes, sqRows, attempts, notifs, enrRes] = await Promise.all([
      supabase.from('courses').select('*').eq('id', sess.course_id).single<Course>(),
      fetchAll<SessionQuestionRow>((from, to) =>
        supabase.from('session_questions').select('*').eq('session_id', sess.id).order('slot').range(from, to),
      ),
      fetchAll<TestAttemptRow>((from, to) =>
        supabase.from('test_attempts').select('*').eq('session_id', sess.id).eq('student_id', uid).range(from, to),
      ),
      fetchAll<NotificationRow>((from, to) =>
        supabase
          .from('notifications')
          .select('*')
          .eq('user_id', uid)
          .eq('kind', 'hint')
          .order('created_at', { ascending: false })
          .range(from, to),
      ),
      supabase
        .from('enrollments')
        .select('batch_id')
        .eq('course_id', sess.course_id)
        .eq('student_id', uid)
        .maybeSingle<{ batch_id: string | null }>(),
    ]);

    let preClosed = false;
    const myBatchId = enrRes.data?.batch_id ?? null;
    if (myBatchId) {
      const { data: runRow } = await supabase
        .from('session_runs')
        .select('attendance_done')
        .eq('session_id', sess.id)
        .eq('batch_id', myBatchId)
        .maybeSingle<{ attendance_done: boolean }>();
      preClosed = Boolean(runRow?.attendance_done);
    }

    if (courseRes.error || !courseRes.data) {
      throw new Error(courseRes.error?.message ?? 'not_found');
    }

    const qIds = sqRows.map((sq) => sq.question_id);
    const [questions, visibleTests, hiddenCounts, drafts, submissions] =
      qIds.length > 0
        ? await Promise.all([
            fetchAll<QuestionRow>((from, to) =>
              supabase.from('questions').select('*').in('id', qIds).range(from, to),
            ),
            fetchAll<TestCaseRow>((from, to) =>
              supabase.from('test_cases').select('*').in('question_id', qIds).order('ord').range(from, to),
            ),
            rpc<Array<{ question_id: string; visible_count: number; hidden_count: number }>>(
              'hidden_test_counts',
              { p_question_ids: qIds },
            ),
            fetchAll<DraftRow>((from, to) =>
              supabase
                .from('drafts')
                .select('*')
                .eq('student_id', uid)
                .in('question_id', qIds)
                .eq('context', 'lab')
                .range(from, to),
            ),
            fetchAll<SubmissionRow>((from, to) =>
              supabase
                .from('submissions')
                .select('*')
                .eq('student_id', uid)
                .in('question_id', qIds)
                .order('created_at', { ascending: false })
                .range(from, to),
            ),
          ])
        : [[], [], [], [], []];

    const workbenchQuestions: WorkbenchQuestion[] = sqRows
      .map((sq) => {
        const q = questions.find((x) => x.id === sq.question_id);
        if (!q) return null;
        const vis = visibleTests.filter((t) => t.question_id === q.id && !t.hidden);
        const cnt = hiddenCounts.find((h) => h.question_id === q.id)?.hidden_count ?? 3;
        return { question: q, visibleTests: vis, hiddenCount: cnt };
      })
      .filter((x): x is WorkbenchQuestion => x !== null);

    const draftMap = new Map<string, string>();
    for (const d of drafts) {
      draftMap.set(`${d.question_id}:${d.lang}`, d.code);
    }

    return {
      session: sess,
      course: courseRes.data,
      workbenchQuestions,
      draftMap,
      submissions,
      preAttempt: attempts.find((a) => a.bank === 'pre') ?? null,
      postAttempt: attempts.find((a) => a.bank === 'post') ?? null,
      preClosed,
      hints: notifs,
    };
  }, [paramSessionId, profile?.id]);

  // Live Realtime listener for incoming hint notifications
  useEffect(() => {
    if (!profile?.id) return;
    const channel = supabase
      .channel(`lab-hints-${profile.id}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'notifications', filter: `user_id=eq.${profile.id}` },
        (payload) => {
          const row = payload.new as NotificationRow;
          if (row.kind === 'hint') {
            setLiveHints((prev) => [row, ...prev]);
          }
        },
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [profile?.id]);

  if (loading && !data) {
    return (
      <main className="st-main-narrow">
        <Skeleton variant="card" rows={2} label="Opening lab workspace…" />
      </main>
    );
  }

  if (error || !data) {
    return (
      <main className="st-main-narrow">
        <ErrorState message={error ?? 'No active lab session found.'} onRetry={reload} />
      </main>
    );
  }

  if (!data.preAttempt?.submitted_at && !data.preClosed && !skipPre) {
    return <Navigate to={`/student/test/${data.session.id}/pre`} replace />;
  }

  const combinedHints = [...liveHints, ...data.hints].filter(
    (h, idx, arr) => arr.findIndex((x) => x.id === h.id) === idx,
  );

  return (
    <>
      {!isFullscreen && typeof document !== 'undefined' && Boolean(document.documentElement.requestFullscreen) ? (
        <div
          style={{
            background: '#1F1F1D',
            color: '#E8E6DF',
            padding: '6px 14px',
            fontSize: 12,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            borderBottom: '1px solid #2C2B28',
          }}
        >
          <span>Lab workspace works best in fullscreen mode.</span>
          <button
            type="button"
            className="btn field-sm"
            onClick={enterFullscreen}
            style={{ background: '#0E5E52', color: '#FFFFFF', borderColor: '#0E5E52' }}
          >
            Enter fullscreen
          </button>
        </div>
      ) : null}
      {duplicateTabOpen ? (
        <div
          role="alert"
          style={{
            background: '#FEF3C7',
            color: '#92400E',
            padding: '8px 16px',
            fontSize: 13,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            borderBottom: '1px solid #F59E0B',
          }}
        >
          <span>This lab is already open in another tab. Autosave is paused here to prevent overwriting your work.</span>
          <button type="button" className="btn field-sm" onClick={takeOverTab}>
            Use this tab
          </button>
        </div>
      ) : null}
      <Workbench
        mode="lab"
        title={`${data.course.code} · S${data.session.n} ${data.session.topic}`}
        allowedLangs={data.course.allowed_langs}
        questions={data.workbenchQuestions}
        initialDrafts={data.draftMap}
        initialSubmissions={data.submissions}
        preAttempt={data.preAttempt}
        postAttempt={data.postAttempt}
        hints={combinedHints}
        timerLabel={`Time left: ${formatHms(secLeft)}`}
        sessionEndsLabel="Closes 23:59"
        onSaveDraft={async (questionId, lang: SupportedLang, code) => {
          if (duplicateTabOpen) return;
          await rpc('save_draft', {
            p_question_id: questionId,
            p_context: 'lab',
            p_lang: lang,
            p_code: code,
          });
        }}
        onRunCompleted={() => {
          void queryClient.invalidateQueries({ queryKey: studentQueryKeys.all });
          reload();
        }}
        onOpenPostTest={() => navigate(`/student/test/${data.session.id}/post`)}
        onExit={() => {
          exitFullscreen();
          navigate('/student');
        }}
      />
    </>
  );
}
