import { useEffect, useMemo, useRef, useState } from 'react';
import { Banner, Card, Chip, Empty, Loading } from '../../../components/ui';
import { errorMessage } from '../../../lib/errors';
import { formatDateTimeIst } from '../../../lib/format';
import { enterFullscreen, exitFullscreen } from '../../../lib/fullscreen';
import { useLoad } from '../../../lib/hooks';
import { renderAnnotationStrokes, useStudentMeetViewer } from '../../../lib/liveMeet';
import { useSession } from '../../../lib/session';
import { rpc, supabase } from '../../../lib/supabase';
import { useClassLiveness } from '../../../lib/useClassLiveness';
import type {
  Course,
  EngagementActivity,
  EngagementLeaderboardRow,
  EngagementResponse,
  FlashcardItem,
  KahootQuestionItem,
  MatchPairItem,
} from '../../../lib/types';
import { StudentShell } from './StudentShell';

const QUIZ_TILES = [
  { bg: '#E21B3C', shape: '▲', label: 'Triangle' },
  { bg: '#1368CE', shape: '◆', label: 'Diamond' },
  { bg: '#D89E00', shape: '●', label: 'Circle' },
  { bg: '#26890C', shape: '■', label: 'Square' },
  { bg: '#0AA3A3', shape: '★', label: 'Star' },
  { bg: '#864CBF', shape: '⬢', label: 'Hex' },
] as const;

const KIND_LABELS: Record<EngagementActivity['kind'], string> = {
  kahoot_quiz: 'Live Quiz',
  flashcards: 'Flashcards',
  match_columns: 'Match Columns',
  wordcloud: 'Brainstorm / Word Cloud',
  youtube: 'YouTube Video',
  ppt: 'PPT Slideshow',
  pdf: 'PDF Viewer',
};

export function StudentEngagementsPage({ embeddedCourseId }: { embeddedCourseId?: string } = {}) {
  const { profile } = useSession();
  const { data, loading, error, reload } = useLoad(async () => {
    if (!profile) return { courses: [] as Course[], activities: [] as EngagementActivity[] };
    let courseIds: string[];
    if (embeddedCourseId) {
      courseIds = [embeddedCourseId];
    } else {
      const { data: enrs } = await supabase
        .from('enrollments')
        .select('course_id')
        .eq('student_id', profile.id);
      courseIds = (enrs ?? []).map((e) => (e as { course_id: string }).course_id);
    }
    if (courseIds.length === 0) return { courses: [] as Course[], activities: [] as EngagementActivity[] };
    const [{ data: courses }, { data: acts }] = await Promise.all([
      supabase.from('courses').select('*').in('id', courseIds),
      supabase
        .from('engagement_activities')
        .select('*')
        .in('course_id', courseIds)
        .neq('status', 'draft')
        .order('created_at', { ascending: false }),
    ]);
    return {
      courses: (courses ?? []) as Course[],
      activities: (acts ?? []) as EngagementActivity[],
    };
  }, [profile?.id]);

  const [activeId, setActiveId] = useState<string>('');
  const [liveActivity, setLiveActivity] = useState<EngagementActivity | null>(null);
  const [fsLost, setFsLost] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);

  // Live Quiz state
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [answeredQs, setAnsweredQs] = useState<Set<number>>(new Set());
  const [selectedAnswers, setSelectedAnswers] = useState<Map<number, number>>(new Map());
  const [earnedPtsMap, setEarnedPtsMap] = useState<Map<number, number>>(new Map());
  const [streak, setStreak] = useState(0);
  const [leaderboard, setLeaderboard] = useState<EngagementLeaderboardRow[]>([]);

  // Flashcards state
  const [cardIdx, setCardIdx] = useState(0);
  const [flipped, setFlipped] = useState(false);

  // Match columns state
  const [selectedLeft, setSelectedLeft] = useState<string | null>(null);
  const [matchedMap, setMatchedMap] = useState<Record<string, string>>({});

  // Wordcloud state
  const [wcInput, setWcInput] = useState('');
  const [wcResponses, setWcResponses] = useState<EngagementResponse[]>([]);

  // PDF / PPT signed URLs
  const [pdfUrl, setPdfUrl] = useState('');
  const [pptEmbedUrl, setPptEmbedUrl] = useState('');
  const [audioMuted, setAudioMuted] = useState(false);

  const meet = useStudentMeetViewer(
    liveActivity?.id ?? null,
    liveActivity?.status === 'live',
    profile?.id ?? '',
    profile?.full_name || 'Student',
  );
  const remoteMediaRef = useRef<HTMLVideoElement | null>(null);
  const studentCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const c = studentCanvasRef.current;
    if (!c) return;
    renderAnnotationStrokes(c, meet.remoteStrokes);
  }, [meet.remoteStrokes]);

  useEffect(() => {
    if (remoteMediaRef.current) {
      remoteMediaRef.current.srcObject = meet.remoteStream;
      if (meet.remoteStream) {
        void remoteMediaRef.current.play().catch(() => {
          // Browser may require a click to unmute
        });
      }
    }
  }, [meet.remoteStream]);

  // Mark student present in engagement_attendance as soon as they are live with camera
  useEffect(() => {
    if (!liveActivity || liveActivity.status !== 'live' || !profile || !meet.cameraStream) return;
    void supabase
      .from('engagement_attendance')
      .upsert(
        {
          activity_id: liveActivity.id,
          course_id: liveActivity.course_id,
          student_id: profile.id,
          status: 'present',
          camera_on: true,
          joined_at: new Date().toISOString(),
          left_at: null,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'activity_id,student_id' },
      )
      .then(({ error: attErr }) => {
        if (attErr) {
          void supabase.from('engagement_responses').insert({
            activity_id: liveActivity.id,
            course_id: liveActivity.course_id,
            student_id: profile.id,
            question_index: -1,
            answer_json: {
              kind: 'attendance',
              status: 'present',
              camera_on: true,
              joined_at: new Date().toISOString(),
            },
            is_correct: true,
            points: 0,
          });
        }
      });
  }, [liveActivity, profile, meet.cameraStream]);

  // Auto-update >80% portal liveness for live engagements tied to the course's active session
  useClassLiveness({
    courseId: liveActivity?.course_id ?? null,
    source: 'engagement',
    enabled: Boolean(liveActivity && liveActivity.status === 'live'),
  });

  // Mark student left_early (absent) if they close/leave before faculty marks completed/closed
  useEffect(() => {
    if (!liveActivity || liveActivity.status !== 'live' || !profile) return;
    const markLeftEarly = () => {
      void supabase.from('engagement_attendance').upsert(
        {
          activity_id: liveActivity.id,
          course_id: liveActivity.course_id,
          student_id: profile.id,
          status: 'left_early',
          camera_on: Boolean(meet.cameraStream),
          left_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'activity_id,student_id' },
      );
    };
    window.addEventListener('beforeunload', markLeftEarly);
    return () => {
      window.removeEventListener('beforeunload', markLeftEarly);
    };
  }, [liveActivity, profile, meet.cameraStream]);

  const courseMap = useMemo(() => {
    const m = new Map<string, Course>();
    for (const c of data?.courses ?? []) m.set(c.id, c);
    return m;
  }, [data?.courses]);

  // Poll active engagement status & lock/unlock fullscreen
  useEffect(() => {
    if (!activeId) return;
    let cancelled = false;

    const sync = async () => {
      const { data: row } = await supabase
        .from('engagement_activities')
        .select('*')
        .eq('id', activeId)
        .single();
      if (cancelled || !row) return;
      const act = row as EngagementActivity;
      setLiveActivity((prev) =>
        prev &&
        prev.id === act.id &&
        prev.status === act.status &&
        prev.current_question_index === act.current_question_index &&
        prev.updated_at === act.updated_at
          ? prev
          : act,
      );

      if (act.status === 'completed' || act.status === 'closed') {
        void exitFullscreen();
        setFsLost(false);
        setMsg({
          text: `Faculty marked "${act.title}" as ${act.status}. Normal screen restored.`,
          ok: true,
        });
        setActiveId('');
        reload();
        return;
      }

      if (act.kind === 'kahoot_quiz') {
        const lb = await rpc<EngagementLeaderboardRow[]>('engagement_leaderboard', {
          p_activity_id: act.id,
        }).catch(() => [] as EngagementLeaderboardRow[]);
        if (!cancelled) setLeaderboard(lb ?? []);
      } else if (act.kind === 'wordcloud') {
        const { data: resp } = await supabase
          .from('engagement_responses')
          .select('*')
          .eq('activity_id', act.id)
          .order('created_at', { ascending: false });
        if (!cancelled) setWcResponses((resp ?? []) as EngagementResponse[]);
      }
    };

    void sync();
    const timer = window.setInterval(() => void sync(), 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeId, reload]);

  // Enforce fullscreen while liveActivity.status === 'live'
  useEffect(() => {
    if (!liveActivity || liveActivity.status !== 'live') return;
    const onFsChange = () => {
      if (!document.fullscreenElement && liveActivity.status === 'live') {
        setFsLost(true);
      } else if (document.fullscreenElement) {
        setFsLost(false);
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, [liveActivity]);

  // Countdown timer for Kahoot & Wordcloud
  useEffect(() => {
    if (!liveActivity || liveActivity.status !== 'live') return;
    const tick = () => {
      const started = liveActivity.question_started_at
        ? new Date(liveActivity.question_started_at).getTime()
        : Date.now();
      let limit = liveActivity.timer_seconds || 20;
      if (liveActivity.kind === 'kahoot_quiz') {
        const qs = (liveActivity.content.questions as KahootQuestionItem[] | undefined) ?? [];
        const q = qs[liveActivity.current_question_index];
        if (q?.timer_seconds) limit = q.timer_seconds;
      }
      const elapsed = Math.floor((Date.now() - started) / 1000);
      setSecondsLeft(Math.max(0, limit - elapsed));
    };
    tick();
    const t = window.setInterval(tick, 500);
    return () => window.clearInterval(t);
  }, [liveActivity]);

  const liveId = liveActivity?.id ?? '';
  const liveKind = liveActivity?.kind ?? '';
  const liveStoragePath = String(liveActivity?.content?.storage_path ?? '');
  const liveDirectUrl = String(liveActivity?.content?.embed_url ?? liveActivity?.content?.url ?? '');

  // Load PDF / PPT signed URL once per activity (never reload iframe on status poll)
  useEffect(() => {
    let cancelled = false;
    if (!liveId || (liveKind !== 'pdf' && liveKind !== 'ppt')) {
      Promise.resolve().then(() => {
        if (!cancelled) {
          setPdfUrl('');
          setPptEmbedUrl('');
        }
      });
      return () => {
        cancelled = true;
      };
    }
    if (liveKind === 'pdf') {
      if (liveStoragePath) {
        supabase.storage
          .from('class-files')
          .createSignedUrl(liveStoragePath, 3600)
          .then(({ data: signed }) => {
            if (!cancelled) setPdfUrl(signed?.signedUrl ?? liveDirectUrl);
          });
      } else {
        Promise.resolve().then(() => {
          if (!cancelled) setPdfUrl(liveDirectUrl);
        });
      }
    } else if (liveKind === 'ppt') {
      const driveMatch = liveDirectUrl.match(/drive\.google\.com\/file\/d\/([^/]+)/);
      const fallbackUrl = driveMatch?.[1]
        ? `https://drive.google.com/file/d/${driveMatch[1]}/preview`
        : liveDirectUrl;
      if (liveStoragePath) {
        supabase.storage
          .from('class-files')
          .createSignedUrl(liveStoragePath, 3600)
          .then(({ data: signed }) => {
            const url = signed?.signedUrl
              ? `https://view.officeapps.live.com/op/embed.aspx?src=${encodeURIComponent(signed.signedUrl)}`
              : fallbackUrl;
            if (!cancelled) setPptEmbedUrl(url);
          });
      } else {
        Promise.resolve().then(() => {
          if (!cancelled) setPptEmbedUrl(fallbackUrl);
        });
      }
    }
    return () => {
      cancelled = true;
    };
  }, [liveId, liveKind, liveStoragePath, liveDirectUrl]);

  const enterActivity = async (act: EngagementActivity) => {
    setMsg(null);
    setAnsweredQs(new Set());
    setSelectedAnswers(new Map());
    setEarnedPtsMap(new Map());
    setStreak(0);
    setCardIdx(0);
    setFlipped(false);
    setMatchedMap({});
    setSelectedLeft(null);
    setLiveActivity(act);
    setActiveId(act.id);
    if (act.status === 'live') {
      const camOk = await meet.startStudentCamera();
      if (profile) {
        await supabase.from('engagement_attendance').upsert(
          {
            activity_id: act.id,
            course_id: act.course_id,
            student_id: profile.id,
            status: 'present',
            camera_on: camOk,
            joined_at: new Date().toISOString(),
            left_at: null,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'activity_id,student_id' },
        );
      }
      const res = await enterFullscreen();
      if (res === 'denied') setFsLost(true);
    }
  };

  const submitKahootAnswer = async (qIdx: number, optIdx: number, q: KahootQuestionItem) => {
    if (!liveActivity || !profile || answeredQs.has(qIdx)) return;
    const isCorrect = optIdx === q.correct_index;
    const pts = isCorrect ? 500 + secondsLeft * 25 : 0;
    try {
      const { error: insErr } = await supabase.from('engagement_responses').insert({
        activity_id: liveActivity.id,
        course_id: liveActivity.course_id,
        student_id: profile.id,
        question_index: qIdx,
        answer_json: { selected_index: optIdx },
        is_correct: isCorrect,
        points: pts,
      });
      if (insErr) throw insErr;
      setAnsweredQs(new Set([...answeredQs, qIdx]));
      setSelectedAnswers((prev) => new Map(prev).set(qIdx, optIdx));
      setEarnedPtsMap((prev) => new Map(prev).set(qIdx, pts));
      setStreak((s) => (isCorrect ? s + 1 : 0));
    } catch (e) {
      setMsg({ text: errorMessage(e), ok: false });
    }
  };

  const submitWordcloud = async () => {
    if (!liveActivity || !profile || !wcInput.trim()) return;
    try {
      const { error: insErr } = await supabase.from('engagement_responses').insert({
        activity_id: liveActivity.id,
        course_id: liveActivity.course_id,
        student_id: profile.id,
        question_index: wcResponses.length,
        answer_json: { text: wcInput.trim() },
        points: 10,
      });
      if (insErr) throw insErr;
      setWcInput('');
    } catch (e) {
      setMsg({ text: errorMessage(e), ok: false });
    }
  };

  const submitMatchColumns = async (pairs: MatchPairItem[]) => {
    if (!liveActivity || !profile) return;
    const correct = pairs.filter((p) => matchedMap[p.left] === p.right).length;
    try {
      const { error: insErr } = await supabase.from('engagement_responses').insert({
        activity_id: liveActivity.id,
        course_id: liveActivity.course_id,
        student_id: profile.id,
        question_index: 0,
        answer_json: { matched: matchedMap },
        is_correct: correct === pairs.length,
        points: correct * 100,
      });
      if (insErr) throw insErr;
      setMsg({ text: `Submitted: ${correct}/${pairs.length} pairs matched.`, ok: true });
    } catch (e) {
      setMsg({ text: errorMessage(e), ok: false });
    }
  };

  const wordCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of wcResponses) {
      const text = String((r.answer_json as { text?: string })?.text ?? '').trim();
      for (const word of text.split(/\s+/)) {
        const clean = word.toLowerCase().replace(/[^a-z0-9-_]/g, '');
        if (clean.length >= 2) counts.set(clean, (counts.get(clean) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 35);
  }, [wcResponses]);

  if (loading && !data) {
    const body = <Loading label="Loading engagements…" />;
    return embeddedCourseId ? body : <StudentShell activeTab="acad">{body}</StudentShell>;
  }

  if (error) {
    const body = <Banner tone="err">{errorMessage(error)}</Banner>;
    return embeddedCourseId ? body : <StudentShell activeTab="acad">{body}</StudentShell>;
  }

  const activities = data?.activities ?? [];
  const liveNowActivities = activities.filter((a) => a.status === 'live');
  const visibleActivities = liveNowActivities.length > 0 ? liveNowActivities : activities;

  const mainContent = (
    <>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {!embeddedCourseId && (
          <div>
            <h1 style={{ margin: 0, fontSize: 22 }}>Classroom Engagements</h1>
            <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--muted)' }}>
              Interactive activities. Live engagements run in locked full-screen until your faculty marks them completed.
            </p>
          </div>
        )}
        {msg && <Banner tone={msg.ok ? 'ok' : 'err'}>{msg.text}</Banner>}

        {visibleActivities.length === 0 ? (
          <Empty
            title="No engagements available"
            body="When your faculty launches a live quiz, flashcards, brainstorm, or media activity, it will appear here."
          />
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(270px, 1fr))', gap: 14 }}>
            {visibleActivities.map((a) => {
              const c = courseMap.get(a.course_id);
              return (
                <Card
                  key={a.id}
                  title={a.title}
                  actions={<Chip tone={a.status === 'live' ? 'good' : 'neutral'}>{a.status}</Chip>}
                >
                  <div className="mono" style={{ fontSize: 12, color: 'var(--muted)' }}>
                    {c?.code ?? ''} · {KIND_LABELS[a.kind]}
                  </div>
                  <div className="mono" style={{ fontSize: 11, color: 'var(--muted)', marginTop: 4 }}>
                    {formatDateTimeIst(a.created_at)}
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ width: '100%', marginTop: 14 }}
                    onClick={() => void enterActivity(a)}
                  >
                    {a.status === 'live' ? 'Enter Live (Fullscreen)' : 'Review Activity'}
                  </button>
                </Card>
              );
            })}
          </div>
        )}
      </div>

      {liveActivity && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9000,
            background: 'var(--bg, #f8fafc)',
            overflowY: 'auto',
            padding: 24,
            display: 'flex',
            flexDirection: 'column',
            gap: 20,
          }}
        >
          <div
            style={{
              maxWidth: 960,
              width: '100%',
              margin: '0 auto',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              borderBottom: '1px solid var(--line)',
              paddingBottom: 14,
            }}
          >
            <div>
              <div className="mono" style={{ fontSize: 11, color: 'var(--accent)', fontWeight: 600 }}>
                {KIND_LABELS[liveActivity.kind]} · {liveActivity.status === 'live' ? 'FULLSCREEN LOCKED' : liveActivity.status}
              </div>
              <h2 style={{ margin: '4px 0 0', fontSize: 20 }}>{liveActivity.title}</h2>
            </div>
            {liveActivity.status !== 'live' ? (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  void exitFullscreen();
                  setLiveActivity(null);
                  setActiveId('');
                }}
              >
                Exit View
              </button>
            ) : (
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                <button
                  type="button"
                  className={`btn field-sm ${meet.handRaised ? 'btn-primary' : ''}`}
                  onClick={() => void meet.raiseHand()}
                >
                  {meet.handRaised ? '✋ Hand Raised (Lower)' : '✋ Raise Hand'}
                </button>
                <button
                  type="button"
                  className={`btn field-sm ${meet.studentMicOn ? 'btn-teal' : ''}`}
                  disabled={!meet.canSpeak}
                  title={meet.canSpeak ? 'Toggle your microphone' : 'Raise hand and wait for faculty approval to unmute'}
                  onClick={() => meet.toggleStudentMic()}
                >
                  {meet.canSpeak ? (meet.studentMicOn ? '🎤 Mic On (Click to Mute)' : '🎤 Unmute Mic (Allowed)') : '🔒 Mic Locked'}
                </button>
                <Chip tone="good">● Cam On</Chip>
                <Chip tone="warn">Locked until faculty closes</Chip>
              </div>
            )}
          </div>

          {liveActivity.status === 'live' && meet.canSpeak && (
            <div
              style={{
                maxWidth: 960,
                width: '100%',
                margin: '0 auto',
                padding: '8px 14px',
                borderRadius: 10,
                background: '#ECFDF5',
                border: '1px solid #10B981',
                color: '#065F46',
                fontSize: 13,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <span>Faculty allowed your microphone. Click Unmute Mic above when you are ready to speak.</span>
              <Chip tone="good">{meet.studentMicOn ? 'Mic Live' : 'Mic Ready'}</Chip>
            </div>
          )}

          {meet.presenterState.note && liveActivity.status === 'live' && (
            <div
              style={{
                maxWidth: 960,
                width: '100%',
                margin: '0 auto',
                padding: '10px 14px',
                borderRadius: 10,
                background: '#1E293B',
                color: '#F8FAFC',
                fontSize: 13,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <Chip tone="good">Faculty Live</Chip>
              <span>{meet.presenterState.note}</span>
            </div>
          )}

          {liveActivity.status === 'live' && !meet.cameraStream && (
            <div
              style={{
                position: 'fixed',
                inset: 0,
                zIndex: 9450,
                background: 'rgba(15, 23, 42, 0.94)',
                color: '#fff',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 24,
                textAlign: 'center',
              }}
            >
              <h3 style={{ margin: 0, fontSize: 22 }}>Camera Required</h3>
              <p style={{ maxWidth: 440, marginTop: 10, fontSize: 14, opacity: 0.85 }}>
                {meet.cameraError || 'Your camera must be turned on to attend this live engagement.'}
              </p>
              <button
                type="button"
                className="btn btn-primary"
                style={{ marginTop: 18 }}
                onClick={() => void meet.startStudentCamera()}
              >
                Turn On Camera
              </button>
            </div>
          )}

          {fsLost && liveActivity.status === 'live' && (
            <div
              style={{
                position: 'fixed',
                inset: 0,
                zIndex: 9500,
                background: 'rgba(15, 23, 42, 0.94)',
                color: '#fff',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 24,
                textAlign: 'center',
              }}
            >
              <h3 style={{ margin: 0, fontSize: 22 }}>Fullscreen Mode Required</h3>
              <p style={{ maxWidth: 440, marginTop: 10, fontSize: 14, opacity: 0.85 }}>
                You cannot return to normal screen while this engagement is live. Wait for your faculty to mark it completed or re-enter fullscreen now.
              </p>
              <button
                type="button"
                className="btn btn-primary"
                style={{ marginTop: 18 }}
                onClick={() => void enterFullscreen().then((r) => r === 'entered' && setFsLost(false))}
              >
                Re-enter Fullscreen
              </button>
            </div>
          )}

          <div style={{ position: 'relative', maxWidth: 960, width: '100%', margin: '0 auto', flex: 1 }}>
            {liveActivity.status === 'live' && (
              <>
                <canvas
                  ref={studentCanvasRef}
                  width={960}
                  height={540}
                  style={{
                    position: 'absolute',
                    inset: 0,
                    width: '100%',
                    height: '100%',
                    zIndex: 30,
                    pointerEvents: 'none',
                  }}
                />
                {meet.remoteLaser && (
                  <div
                    style={{
                      position: 'absolute',
                      left: `${meet.remoteLaser.x * 100}%`,
                      top: `${meet.remoteLaser.y * 100}%`,
                      width: 16,
                      height: 16,
                      borderRadius: 999,
                      background: '#EF4444',
                      boxShadow: '0 0 12px 4px rgba(239, 68, 68, 0.75)',
                      transform: 'translate(-50%, -50%)',
                      zIndex: 35,
                      pointerEvents: 'none',
                    }}
                  />
                )}
              </>
            )}
            {liveActivity.kind === 'kahoot_quiz' && (() => {
              const qs = (liveActivity.content.questions as KahootQuestionItem[] | undefined) ?? [];
              const qIdx = liveActivity.current_question_index;
              const q = qs[qIdx];
              const answered = answeredQs.has(qIdx);
              const chosenIdx = selectedAnswers.get(qIdx);
              const timedOut = liveActivity.status === 'live' && secondsLeft === 0 && !answered;
              const reveal = answered || timedOut || liveActivity.status !== 'live';
              const qLimit = q?.timer_seconds || liveActivity.timer_seconds || 20;
              const timerPct = qLimit > 0 ? Math.max(0, Math.min(100, (secondsLeft / qLimit) * 100)) : 0;
              const myScore = leaderboard.find((r) => r.student_id === profile?.id)?.total_points ?? 0;
              const isDone = liveActivity.status !== 'live';

              return (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 16,
                    padding: 20,
                    borderRadius: 18,
                    background: 'linear-gradient(135deg, #2b1055 0%, #46178f 55%, #1e3a8a 100%)',
                    color: '#FFFFFF',
                    boxShadow: '0 20px 48px rgba(15, 23, 42, 0.35)',
                  }}
                >
                  {/* Top Segmented Progress Bar */}
                  {qs.length > 0 && (
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      {qs.map((_, i) => (
                        <div
                          key={i}
                          style={{
                            flex: 1,
                            height: 6,
                            borderRadius: 999,
                            background: i <= qIdx || isDone ? '#FFFFFF' : 'rgba(255,255,255,0.28)',
                            transition: 'background 200ms ease',
                          }}
                        />
                      ))}
                      <span className="mono" style={{ fontSize: 12, fontWeight: 700, marginLeft: 8 }}>
                        {Math.min(qIdx + 1, qs.length)} / {qs.length}
                      </span>
                    </div>
                  )}

                  {!isDone && q ? (
                    <>
                      {/* Question Prompt Card */}
                      <div
                        style={{
                          background: 'rgba(255,255,255,0.96)',
                          color: '#141413',
                          borderRadius: 14,
                          padding: '20px 24px',
                          textAlign: 'center',
                          boxShadow: '0 8px 24px rgba(0,0,0,0.18)',
                        }}
                      >
                        <div className="mono" style={{ fontSize: 11, color: '#6B6A63', marginBottom: 6 }}>
                          QUESTION {qIdx + 1} OF {qs.length}
                        </div>
                        <div style={{ fontSize: 20, fontWeight: 700, lineHeight: 1.35 }}>{q.prompt}</div>
                      </div>

                      {/* Immediate Feedback Banner */}
                      {reveal && (
                        <div
                          style={{
                            padding: '10px 16px',
                            borderRadius: 10,
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            fontWeight: 700,
                            fontSize: 14,
                            background:
                              chosenIdx === q.correct_index ? '#26890C' : '#E21B3C',
                            boxShadow: '0 4px 12px rgba(0,0,0,0.2)',
                          }}
                        >
                          <span>
                            {chosenIdx === q.correct_index
                              ? `✓ Correct! +${earnedPtsMap.get(qIdx) ?? 0} pts`
                              : timedOut
                                ? '✕ Time is up!'
                                : '✕ Incorrect'}
                          </span>
                          {streak > 1 && <span>🔥 Streak: {streak}</span>}
                        </div>
                      )}

                      {/* 2x2 Colorblind-Accessible 3D Answer Tiles */}
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
                          gap: 12,
                        }}
                      >
                        {q.options.map((opt, oi) => {
                          const theme = QUIZ_TILES[oi % QUIZ_TILES.length] ?? QUIZ_TILES[0];
                          const isCorrectOpt = oi === q.correct_index;
                          const isChosen = chosenIdx === oi;
                          const dimmed = reveal && !isCorrectOpt && !isChosen;
                          return (
                            <button
                              key={oi}
                              type="button"
                              disabled={answered || timedOut}
                              onClick={() => void submitKahootAnswer(qIdx, oi, q)}
                              style={{
                                position: 'relative',
                                minHeight: 78,
                                padding: '16px 42px 16px 46px',
                                borderRadius: 8,
                                border: 'none',
                                borderBottom: '4px solid rgba(0,0,0,0.28)',
                                background: reveal && isCorrectOpt ? '#26890C' : theme.bg,
                                color: '#FFFFFF',
                                textAlign: 'left',
                                fontSize: 15,
                                fontWeight: 700,
                                cursor: answered || timedOut ? 'default' : 'pointer',
                                opacity: dimmed ? 0.4 : 1,
                                transition: 'transform 120ms ease, opacity 180ms ease',
                                display: 'flex',
                                alignItems: 'center',
                              }}
                            >
                              <span
                                aria-hidden="true"
                                style={{
                                  position: 'absolute',
                                  left: 14,
                                  top: '50%',
                                  transform: 'translateY(-50%)',
                                  fontSize: 18,
                                  opacity: 0.92,
                                }}
                              >
                                {theme.shape}
                              </span>
                              <span>{opt}</span>
                              {reveal && (isCorrectOpt || isChosen) && (
                                <span
                                  style={{
                                    position: 'absolute',
                                    right: 12,
                                    top: '50%',
                                    transform: 'translateY(-50%)',
                                    width: 24,
                                    height: 24,
                                    borderRadius: 999,
                                    background: '#FFFFFF',
                                    color: isCorrectOpt ? '#26890C' : '#E21B3C',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    fontSize: 13,
                                    fontWeight: 800,
                                  }}
                                >
                                  {isCorrectOpt ? '✓' : '✕'}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>

                      {/* Horizontal Countdown Bar */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <div
                          style={{
                            flex: 1,
                            height: 10,
                            borderRadius: 999,
                            background: 'rgba(255,255,255,0.2)',
                            overflow: 'hidden',
                          }}
                        >
                          <div
                            style={{
                              width: `${timerPct}%`,
                              height: '100%',
                              background: secondsLeft <= 5 ? '#FF3B30' : '#38BDF8',
                              transition: 'width 400ms linear',
                            }}
                          />
                        </div>
                        <span className="mono" style={{ fontSize: 14, fontWeight: 700, minWidth: 34, textAlign: 'right' }}>
                          {secondsLeft}s
                        </span>
                      </div>
                    </>
                  ) : null}

                  {/* Final Stepped Podium when Quiz Completed */}
                  {isDone && leaderboard.length > 0 && (
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'center',
                        alignItems: 'flex-end',
                        gap: 14,
                        paddingTop: 18,
                      }}
                    >
                      {[1, 0, 2].map((rankIdx) => {
                        const row = leaderboard[rankIdx];
                        if (!row) return null;
                        const heights = [130, 96, 76];
                        const colors = ['#F59E0B', '#94A3B8', '#B45309'];
                        return (
                          <div
                            key={row.student_id}
                            style={{
                              flex: '0 1 160px',
                              display: 'flex',
                              flexDirection: 'column',
                              alignItems: 'center',
                              textAlign: 'center',
                            }}
                          >
                            <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 4 }}>{row.full_name}</div>
                            <div className="mono" style={{ fontSize: 11, opacity: 0.85, marginBottom: 8 }}>
                              {row.total_points} pts
                            </div>
                            <div
                              style={{
                                width: '100%',
                                height: heights[rankIdx],
                                borderRadius: '10px 10px 0 0',
                                background: colors[rankIdx],
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                fontSize: 28,
                                fontWeight: 800,
                                boxShadow: '0 8px 20px rgba(0,0,0,0.25)',
                              }}
                            >
                              {rankIdx + 1}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Scoreboard */}
                  <div
                    style={{
                      background: 'rgba(15, 23, 42, 0.45)',
                      backdropFilter: 'blur(12px)',
                      border: '1px solid rgba(255,255,255,0.16)',
                      borderRadius: 12,
                      padding: 14,
                    }}
                  >
                    <div className="mono" style={{ fontSize: 11, opacity: 0.8, marginBottom: 8 }}>
                      SCOREBOARD (TOP 5)
                    </div>
                    {leaderboard.length === 0 ? (
                      <div style={{ fontSize: 13, opacity: 0.8 }}>Scores will appear here as students answer.</div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        {leaderboard.slice(0, 5).map((row, idx) => {
                          const isMe = row.student_id === profile?.id;
                          return (
                            <div
                              key={row.student_id}
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                padding: '8px 12px',
                                borderRadius: 8,
                                background: isMe ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.08)',
                                fontWeight: isMe ? 700 : 500,
                                fontSize: 13,
                              }}
                            >
                              <span>
                                <strong className="mono" style={{ marginRight: 8 }}>#{idx + 1}</strong>
                                {row.full_name} {row.roll_no ? `(${row.roll_no})` : ''}
                              </span>
                              <span className="mono">{row.total_points} pts</span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Persistent Bottom Player Status Bar */}
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      borderTop: '1px solid rgba(255,255,255,0.18)',
                      paddingTop: 10,
                      fontSize: 13,
                    }}
                  >
                    <span>
                      <strong>{profile?.full_name || 'Student'}</strong>{' '}
                      <span className="mono" style={{ opacity: 0.8 }}>{profile?.roll_no || ''}</span>
                    </span>
                    <span
                      className="mono"
                      style={{
                        background: 'rgba(255,255,255,0.2)',
                        padding: '4px 10px',
                        borderRadius: 999,
                        fontWeight: 700,
                      }}
                    >
                      {myScore} pts
                    </span>
                  </div>
                </div>
              );
            })()}

            {liveActivity.kind === 'flashcards' && (() => {
              const cards = (liveActivity.content.cards as FlashcardItem[] | undefined) ?? [];
              const card = cards[cardIdx];
              if (!card) return <Empty title="No flashcards" body="No cards configured." />;
              return (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 16 }}>
                  <button
                    type="button"
                    onClick={() => setFlipped(!flipped)}
                    style={{
                      minHeight: 240,
                      width: '100%',
                      maxWidth: 600,
                      borderRadius: 14,
                      border: '2px solid var(--accent)',
                      background: 'var(--surface)',
                      padding: 28,
                      cursor: 'pointer',
                    }}
                  >
                    <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                      {flipped ? 'BACK (CLICK TO FLIP)' : 'FRONT (CLICK TO FLIP)'}
                    </div>
                    <div style={{ marginTop: 12, fontSize: 20, fontWeight: 600 }}>
                      {flipped ? card.back : card.front}
                    </div>
                  </button>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      disabled={cardIdx === 0}
                      onClick={() => {
                        setCardIdx(cardIdx - 1);
                        setFlipped(false);
                      }}
                    >
                      Previous
                    </button>
                    <span className="mono" style={{ fontSize: 13 }}>
                      {cardIdx + 1} / {cards.length}
                    </span>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={cardIdx >= cards.length - 1}
                      onClick={() => {
                        setCardIdx(cardIdx + 1);
                        setFlipped(false);
                      }}
                    >
                      Next
                    </button>
                  </div>
                </div>
              );
            })()}

            {liveActivity.kind === 'match_columns' && (() => {
              const pairs = (liveActivity.content.pairs as MatchPairItem[] | undefined) ?? [];
              const rights = [...pairs].map((p) => p.right).sort();
              return (
                <Card title="Match Column A with Column B">
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {pairs.map((p) => (
                        <button
                          key={p.left}
                          type="button"
                          onClick={() => setSelectedLeft(p.left)}
                          style={{
                            padding: 12,
                            borderRadius: 8,
                            textAlign: 'left',
                            cursor: 'pointer',
                            border:
                              selectedLeft === p.left
                                ? '2px solid var(--accent)'
                                : matchedMap[p.left]
                                  ? '1px solid var(--good)'
                                  : '1px solid var(--line)',
                            background: 'var(--surface)',
                          }}
                        >
                          <div style={{ fontWeight: 500 }}>{p.left}</div>
                          {matchedMap[p.left] && (
                            <div className="mono" style={{ fontSize: 11, color: 'var(--accent)', marginTop: 4 }}>
                              → {matchedMap[p.left]}
                            </div>
                          )}
                        </button>
                      ))}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {rights.map((r) => (
                        <button
                          key={r}
                          type="button"
                          onClick={() => {
                            if (!selectedLeft) return;
                            setMatchedMap({ ...matchedMap, [selectedLeft]: r });
                            setSelectedLeft(null);
                          }}
                          style={{
                            padding: 12,
                            borderRadius: 8,
                            textAlign: 'left',
                            cursor: 'pointer',
                            border: '1px solid var(--line)',
                            background: 'var(--surface)',
                          }}
                        >
                          {r}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div style={{ marginTop: 14, display: 'flex', justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => void submitMatchColumns(pairs)}
                    >
                      Submit Matches
                    </button>
                  </div>
                </Card>
              );
            })()}

            {liveActivity.kind === 'wordcloud' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <Card
                  title={String(liveActivity.content.prompt ?? 'Brainstorming')}
                  actions={<Chip tone="warn">Countdown: {secondsLeft}s remaining</Chip>}
                >
                  <div style={{ display: 'flex', gap: 10 }}>
                    <input
                      className="field"
                      style={{ flex: 1 }}
                      placeholder="Type a short idea or snapshot…"
                      disabled={liveActivity.status === 'live' && secondsLeft === 0}
                      value={wcInput}
                      onChange={(e) => setWcInput(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={liveActivity.status === 'live' && secondsLeft === 0}
                      onClick={() => void submitWordcloud()}
                    >
                      Post Snapshot
                    </button>
                  </div>
                </Card>

                {(secondsLeft === 0 || liveActivity.status !== 'live') && (
                  <Card title="Class Word Cloud & Snapshots">
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                      {wordCounts.map(([w, count]) => (
                        <Chip key={w} tone="good">
                          <span style={{ fontSize: `${Math.min(22, 12 + count * 2)}px` }}>
                            {w} ({count})
                          </span>
                        </Chip>
                      ))}
                    </div>
                  </Card>
                )}
              </div>
            )}

            {liveActivity.status === 'live' && meet.presenterState.screenSharing && meet.remoteStream ? (
              <Card
                title={`${liveActivity.title} — Faculty Live Screen`}
                actions={<Chip tone="good">● Live · View Only</Chip>}
              >
                <div
                  style={{ position: 'relative', width: '100%', borderRadius: 10, overflow: 'hidden', background: '#000' }}
                  onContextMenu={(e) => e.preventDefault()}
                >
                  <video
                    autoPlay
                    playsInline
                    muted={audioMuted}
                    ref={(el) => {
                      if (el && meet.remoteStream && el.srcObject !== meet.remoteStream) {
                        el.srcObject = meet.remoteStream;
                      }
                    }}
                    style={{
                      width: '100%',
                      aspectRatio: '16 / 9',
                      maxHeight: 560,
                      objectFit: 'contain',
                      display: 'block',
                      pointerEvents: 'none',
                      userSelect: 'none',
                    }}
                  />
                </div>
              </Card>
            ) : (
              <>
                {liveActivity.kind === 'youtube' && (
                  <Card
                    title={liveActivity.title}
                    actions={liveActivity.status === 'live' ? <Chip tone="neutral">View Only</Chip> : undefined}
                  >
                    <div
                      style={{ position: 'relative', width: '100%' }}
                      onContextMenu={(e) => e.preventDefault()}
                    >
                      <iframe
                        title={liveActivity.title}
                        style={{ width: '100%', aspectRatio: '16 / 9', borderRadius: 8, border: '1px solid var(--line)' }}
                        src={
                          liveActivity.status === 'live'
                            ? `https://www.youtube.com/embed/${String(liveActivity.content.video_id ?? '')}?controls=0&disablekb=1&modestbranding=1&rel=0&fs=0`
                            : `https://www.youtube.com/embed/${String(liveActivity.content.video_id ?? '')}`
                        }
                        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                      />
                      {liveActivity.status === 'live' && (
                        <div
                          aria-label="View-only presentation lock"
                          style={{ position: 'absolute', inset: 0, zIndex: 25, pointerEvents: 'auto', userSelect: 'none' }}
                          onContextMenu={(e) => e.preventDefault()}
                        />
                      )}
                    </div>
                  </Card>
                )}

                {liveActivity.kind === 'ppt' && (
                  <Card
                    title={liveActivity.title}
                    actions={liveActivity.status === 'live' ? <Chip tone="neutral">View Only · Watching Faculty</Chip> : undefined}
                  >
                    {pptEmbedUrl ? (
                      <div
                        style={{ position: 'relative', width: '100%' }}
                        onContextMenu={(e) => e.preventDefault()}
                      >
                        <iframe
                          title={liveActivity.title}
                          style={{ width: '100%', height: 540, borderRadius: 8, border: '1px solid var(--line)', background: '#fff' }}
                          src={pptEmbedUrl}
                        />
                        {liveActivity.status === 'live' && (
                          <div
                            aria-label="View-only slides lock"
                            style={{ position: 'absolute', inset: 0, zIndex: 25, pointerEvents: 'auto', userSelect: 'none' }}
                            onContextMenu={(e) => e.preventDefault()}
                          />
                        )}
                      </div>
                    ) : (
                      <div style={{ padding: 40, textAlign: 'center', color: 'var(--muted)' }}>Loading presentation…</div>
                    )}
                  </Card>
                )}

                {liveActivity.kind === 'pdf' && (
                  <Card
                    title={liveActivity.title}
                    actions={
                      liveActivity.status === 'live' ? (
                        <Chip tone="neutral">View Only · Page {(meet.presenterState.slideIndex || 0) + 1}</Chip>
                      ) : undefined
                    }
                  >
                    {pdfUrl ? (
                      <div
                        style={{ position: 'relative', width: '100%' }}
                        onContextMenu={(e) => e.preventDefault()}
                      >
                        <iframe
                          key={`${liveActivity.id}-pdf-p${(meet.presenterState.slideIndex || 0) + 1}`}
                          title={liveActivity.title}
                          style={{ width: '100%', height: 600, borderRadius: 8, border: '1px solid var(--line)', background: '#fff' }}
                          src={`${pdfUrl.split('#')[0]}#page=${Math.max(1, (meet.presenterState.slideIndex || 0) + 1)}&toolbar=0&navpanes=0&scrollbar=0`}
                        />
                        {liveActivity.status === 'live' && (
                          <div
                            aria-label="View-only PDF lock"
                            style={{ position: 'absolute', inset: 0, zIndex: 25, pointerEvents: 'auto', userSelect: 'none' }}
                            onContextMenu={(e) => e.preventDefault()}
                          />
                        )}
                      </div>
                    ) : (
                      <div style={{ padding: 40, textAlign: 'center', color: 'var(--muted)' }}>Loading PDF…</div>
                    )}
                  </Card>
                )}
              </>
            )}
          </div>

          {liveActivity.status === 'live' && meet.activePoll && (
            <div
              style={{
                position: 'fixed',
                left: 20,
                bottom: 20,
                zIndex: 9250,
                width: 280,
                padding: 14,
                borderRadius: 12,
                background: '#1E293B',
                color: '#F8FAFC',
                border: '1px solid rgba(255,255,255,0.18)',
                boxShadow: '0 14px 36px rgba(0,0,0,0.4)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div className="mono" style={{ fontSize: 10, color: '#38BDF8' }}>FACULTY QUICK CHECK</div>
              <div style={{ fontSize: 13, fontWeight: 600 }}>{meet.activePoll.question}</div>
              {meet.pollVoted ? (
                <div className="mono" style={{ fontSize: 12, color: '#34D399' }}>✓ Response sent</div>
              ) : (
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-teal field-sm"
                    style={{ flex: 1 }}
                    onClick={() => void meet.voteQuickPoll('yes')}
                  >
                    ✓ Got it
                  </button>
                  <button
                    type="button"
                    className="btn field-sm"
                    style={{ flex: 1, background: '#F59E0B', color: '#141413', border: 'none' }}
                    onClick={() => void meet.voteQuickPoll('confused')}
                  >
                    ? Explain
                  </button>
                </div>
              )}
            </div>
          )}

          {liveActivity.status === 'live' &&
            (meet.presenterState.micOn ||
              meet.presenterState.camOn ||
              meet.presenterState.screenSharing ||
              meet.remoteStream) && (
              <div
                style={{
                  position: 'fixed',
                  right: 20,
                  bottom: 20,
                  zIndex: 9200,
                  width: 240,
                  borderRadius: 14,
                  background: '#1C1C1E',
                  color: '#FFFFFF',
                  border: '1px solid rgba(255,255,255,0.16)',
                  boxShadow: '0 16px 40px rgba(0,0,0,0.45)',
                  overflow: 'hidden',
                }}
              >
                {!meet.presenterState.screenSharing && (
                  <video
                    ref={remoteMediaRef}
                    autoPlay
                    playsInline
                    muted={audioMuted}
                    style={{
                      width: '100%',
                      height: meet.presenterState.camOn ? 150 : 1,
                      opacity: meet.presenterState.camOn ? 1 : 0,
                      objectFit: 'cover',
                      background: '#000',
                      display: 'block',
                    }}
                  />
                )}
                {!meet.presenterState.camOn && (
                  <div style={{ padding: '16px 14px 8px', display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span
                      style={{
                        width: 36,
                        height: 36,
                        borderRadius: 999,
                        background: '#0E5E52',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontWeight: 700,
                      }}
                    >
                      F
                    </span>
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 600 }}>Faculty Presenting</div>
                      <div className="mono" style={{ fontSize: 11, color: '#34D399' }}>● Live Audio</div>
                    </div>
                  </div>
                )}
                <div
                  style={{
                    padding: '8px 12px',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    borderTop: '1px solid rgba(255,255,255,0.12)',
                    fontSize: 11,
                  }}
                >
                  <span className="mono">{meet.presenterState.camOn ? '● Live Meet' : 'Audio connected'}</span>
                  <button
                    type="button"
                    className="btn field-sm"
                    style={{ background: 'rgba(255,255,255,0.15)', color: '#fff', border: 'none' }}
                    onClick={() => {
                      setAudioMuted((m) => !m);
                      if (remoteMediaRef.current) void remoteMediaRef.current.play().catch(() => {});
                    }}
                  >
                    {audioMuted ? 'Unmute' : 'Mute'}
                  </button>
                </div>
              </div>
            )}
        </div>
      )}
    </>
  );

  return embeddedCourseId ? mainContent : <StudentShell activeTab="acad">{mainContent}</StudentShell>;
}
