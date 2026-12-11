import { useEffect, useMemo, useState } from 'react';
import { Banner, Card, Chip, Empty, Loading } from '../../../components/ui';
import { errorMessage } from '../../../lib/errors';
import { formatDateTimeIst } from '../../../lib/format';
import { enterFullscreen, exitFullscreen } from '../../../lib/fullscreen';
import { useLoad } from '../../../lib/hooks';
import { useSession } from '../../../lib/session';
import { rpc, supabase } from '../../../lib/supabase';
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

const KIND_LABELS: Record<EngagementActivity['kind'], string> = {
  kahoot_quiz: 'Kahoot Quiz',
  flashcards: 'Flashcards',
  match_columns: 'Match Columns',
  wordcloud: 'Brainstorm / Word Cloud',
  youtube: 'YouTube Video',
  ppt: 'PPT Slideshow',
  pdf: 'PDF Viewer',
};

export function StudentEngagementsPage() {
  const { profile } = useSession();
  const { data, loading, error, reload } = useLoad(async () => {
    if (!profile) return { courses: [] as Course[], activities: [] as EngagementActivity[] };
    const { data: enrs } = await supabase
      .from('enrollments')
      .select('course_id')
      .eq('student_id', profile.id);
    const courseIds = (enrs ?? []).map((e) => (e as { course_id: string }).course_id);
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

  // Kahoot state
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [answeredQs, setAnsweredQs] = useState<Set<number>>(new Set());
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

  // PDF signed URL
  const [pdfUrl, setPdfUrl] = useState('');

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
      setLiveActivity(act);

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

  // Load PDF signed URL when entering PDF engagement
  useEffect(() => {
    let cancelled = false;
    if (!liveActivity || liveActivity.kind !== 'pdf') {
      Promise.resolve().then(() => {
        if (!cancelled) setPdfUrl('');
      });
      return () => {
        cancelled = true;
      };
    }
    const sp = liveActivity.content.storage_path as string | null | undefined;
    const direct = liveActivity.content.url as string | null | undefined;
    if (sp) {
      supabase.storage
        .from('class-files')
        .createSignedUrl(sp, 3600)
        .then(({ data: signed }) => {
          if (!cancelled) setPdfUrl(signed?.signedUrl ?? direct ?? '');
        });
    } else {
      Promise.resolve().then(() => {
        if (!cancelled) setPdfUrl(direct ?? '');
      });
    }
    return () => {
      cancelled = true;
    };
  }, [liveActivity]);

  const enterActivity = async (act: EngagementActivity) => {
    setMsg(null);
    setAnsweredQs(new Set());
    setCardIdx(0);
    setFlipped(false);
    setMatchedMap({});
    setSelectedLeft(null);
    setLiveActivity(act);
    setActiveId(act.id);
    if (act.status === 'live') {
      const res = await enterFullscreen();
      if (res === 'denied') setFsLost(true);
    }
  };

  const submitKahootAnswer = async (qIdx: number, optIdx: number, q: KahootQuestionItem) => {
    if (!liveActivity || !profile || answeredQs.has(qIdx)) return;
    const isCorrect = optIdx === q.correct_index;
    const pts = isCorrect ? 500 + secondsLeft * 25 : 0;
    try {
      const { error: insErr } = await supabase.from('engagement_responses').upsert(
        {
          activity_id: liveActivity.id,
          course_id: liveActivity.course_id,
          student_id: profile.id,
          question_index: qIdx,
          answer_json: { selected_index: optIdx },
          is_correct: isCorrect,
          points: pts,
        },
        { onConflict: 'activity_id,student_id,question_index' },
      );
      if (insErr) throw insErr;
      setAnsweredQs(new Set([...answeredQs, qIdx]));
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
      await supabase.from('engagement_responses').upsert(
        {
          activity_id: liveActivity.id,
          course_id: liveActivity.course_id,
          student_id: profile.id,
          question_index: 0,
          answer_json: { matched: matchedMap },
          is_correct: correct === pairs.length,
          points: correct * 100,
        },
        { onConflict: 'activity_id,student_id,question_index' },
      );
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
    return (
      <StudentShell activeTab="acad">
        <Loading label="Loading engagements…" />
      </StudentShell>
    );
  }

  if (error) {
    return (
      <StudentShell activeTab="acad">
        <Banner tone="err">{errorMessage(error)}</Banner>
      </StudentShell>
    );
  }

  const activities = data?.activities ?? [];

  return (
    <StudentShell activeTab="acad">
      <div className="mb-4">
        <h1 className="text-xl font-bold text-ink">Classroom Engagements</h1>
        <p className="text-sm text-ink-3">
          Interactive activities. Live engagements run in locked full-screen until your faculty marks them completed.
        </p>
      </div>
      {msg && <Banner tone={msg.ok ? 'ok' : 'err'}>{msg.text}</Banner>}

      {activities.length === 0 ? (
        <Empty
          title="No engagements available"
          body="When your faculty launches a Kahoot quiz, flashcards, brainstorm, or media activity, it will appear here."
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {activities.map((a) => {
            const c = courseMap.get(a.course_id);
            return (
              <Card
                key={a.id}
                title={a.title}
                actions={<Chip tone={a.status === 'live' ? 'good' : 'neutral'}>{a.status}</Chip>}
              >
                <div className="flex items-center justify-between text-xs text-ink-3">
                  <span>{c?.code ?? ''} · {KIND_LABELS[a.kind]}</span>
                  <span>{formatDateTimeIst(a.created_at)}</span>
                </div>
                <button
                  type="button"
                  className="btn-primary mt-4 w-full py-2 text-sm"
                  onClick={() => void enterActivity(a)}
                >
                  {a.status === 'live' ? 'Enter Live (Fullscreen)' : 'Review Activity'}
                </button>
              </Card>
            );
          })}
        </div>
      )}

      {liveActivity && (
        <div className="fixed inset-0 z-50 flex flex-col overflow-auto bg-bg p-6">
          <div className="mx-auto flex w-full max-w-4xl items-center justify-between border-b border-line pb-4">
            <div>
              <div className="text-xs font-semibold uppercase tracking-wide text-accent">
                {KIND_LABELS[liveActivity.kind]} · {liveActivity.status === 'live' ? 'FULLSCREEN LOCKED' : liveActivity.status}
              </div>
              <h2 className="text-xl font-bold text-ink">{liveActivity.title}</h2>
            </div>
            {liveActivity.status !== 'live' ? (
              <button
                type="button"
                className="btn-ghost border border-line px-4 py-2 text-sm"
                onClick={() => {
                  void exitFullscreen();
                  setLiveActivity(null);
                  setActiveId('');
                }}
              >
                Exit View
              </button>
            ) : (
              <Chip tone="warn">Locked until faculty closes</Chip>
            )}
          </div>

          {fsLost && liveActivity.status === 'live' && (
            <div className="fixed inset-0 z-[60] flex flex-col items-center justify-center bg-black/90 p-6 text-center text-white">
              <h3 className="text-xl font-bold">Fullscreen Mode Required</h3>
              <p className="mt-2 max-w-md text-sm text-white/80">
                You cannot return to normal screen while this engagement is live. Wait for your faculty to mark it completed or re-enter fullscreen now.
              </p>
              <button
                type="button"
                className="btn-primary mt-5 px-6 py-2.5 text-sm"
                onClick={() => void enterFullscreen().then((r) => r === 'entered' && setFsLost(false))}
              >
                Re-enter Fullscreen
              </button>
            </div>
          )}

          <div className="mx-auto mt-6 w-full max-w-4xl flex-1">
            {liveActivity.kind === 'kahoot_quiz' && (() => {
              const qs = (liveActivity.content.questions as KahootQuestionItem[] | undefined) ?? [];
              const qIdx = liveActivity.current_question_index;
              const q = qs[qIdx];
              const answered = answeredQs.has(qIdx);
              return (
                <div className="space-y-6">
                  {q ? (
                    <Card
                      title={`Question ${qIdx + 1} of ${qs.length}`}
                      actions={
                        <Chip tone={liveActivity.status === 'live' ? 'warn' : 'good'}>
                          {liveActivity.status === 'live' ? `Time left: ${secondsLeft}s` : 'Quiz finished'}
                        </Chip>
                      }
                    >
                      <div className="text-lg font-semibold text-ink">{q.prompt}</div>
                      <div className="mt-4 grid gap-3 md:grid-cols-2">
                        {q.options.map((opt, oi) => (
                          <button
                            key={oi}
                            type="button"
                            disabled={answered || (liveActivity.status === 'live' && secondsLeft === 0)}
                            onClick={() => void submitKahootAnswer(qIdx, oi, q)}
                            className={`rounded-xl border p-4 text-left text-sm font-medium transition ${
                              answered && oi === q.correct_index
                                ? 'border-emerald-500 bg-emerald-500/10'
                                : 'border-line bg-surface hover:border-accent'
                            }`}
                          >
                            {opt}
                          </button>
                        ))}
                      </div>
                      {answered && (
                        <div className="mt-3 text-sm font-medium text-accent">
                          Answer recorded! Waiting for next question or leaderboard…
                        </div>
                      )}
                    </Card>
                  ) : null}

                  <Card title="Leaderboard">
                    {leaderboard.length === 0 ? (
                      <div className="text-sm text-ink-3">Scores will appear here as students answer.</div>
                    ) : (
                      <div className="divide-y divide-line">
                        {leaderboard.map((row, idx) => (
                          <div key={row.student_id} className="flex items-center justify-between py-2 text-sm">
                            <span>
                              <strong>#{idx + 1}</strong> {row.full_name} ({row.roll_no})
                            </span>
                            <span className="font-mono text-xs">{row.total_points} pts</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </Card>
                </div>
              );
            })()}

            {liveActivity.kind === 'flashcards' && (() => {
              const cards = (liveActivity.content.cards as FlashcardItem[] | undefined) ?? [];
              const card = cards[cardIdx];
              if (!card) return <Empty title="No flashcards" body="No cards configured." />;
              return (
                <div className="space-y-4 text-center">
                  <button
                    type="button"
                    onClick={() => setFlipped(!flipped)}
                    className="mx-auto flex min-h-[260px] w-full max-w-xl flex-col items-center justify-center rounded-2xl border-2 border-accent/40 bg-surface p-8 shadow-sm"
                  >
                    <div className="text-xs font-semibold uppercase tracking-wide text-ink-3">
                      {flipped ? 'Back (Click to flip)' : 'Front (Click to flip)'}
                    </div>
                    <div className="mt-3 text-xl font-semibold text-ink">
                      {flipped ? card.back : card.front}
                    </div>
                  </button>
                  <div className="flex items-center justify-center gap-3">
                    <button
                      type="button"
                      className="btn-ghost border border-line px-4 py-2 text-sm"
                      disabled={cardIdx === 0}
                      onClick={() => {
                        setCardIdx(cardIdx - 1);
                        setFlipped(false);
                      }}
                    >
                      Previous
                    </button>
                    <span className="text-sm text-ink-2">
                      {cardIdx + 1} / {cards.length}
                    </span>
                    <button
                      type="button"
                      className="btn-primary px-4 py-2 text-sm"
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
                  <div className="grid gap-6 md:grid-cols-2">
                    <div className="space-y-2">
                      {pairs.map((p) => (
                        <button
                          key={p.left}
                          type="button"
                          onClick={() => setSelectedLeft(p.left)}
                          className={`w-full rounded-lg border p-3 text-left text-sm ${
                            selectedLeft === p.left
                              ? 'border-accent bg-accent-soft/30'
                              : matchedMap[p.left]
                                ? 'border-emerald-500/50 bg-emerald-500/5'
                                : 'border-line bg-surface'
                          }`}
                        >
                          <div className="font-medium">{p.left}</div>
                          {matchedMap[p.left] && (
                            <div className="mt-1 text-xs text-accent">→ {matchedMap[p.left]}</div>
                          )}
                        </button>
                      ))}
                    </div>
                    <div className="space-y-2">
                      {rights.map((r) => (
                        <button
                          key={r}
                          type="button"
                          onClick={() => {
                            if (!selectedLeft) return;
                            setMatchedMap({ ...matchedMap, [selectedLeft]: r });
                            setSelectedLeft(null);
                          }}
                          className="w-full rounded-lg border border-line bg-surface p-3 text-left text-sm hover:border-accent"
                        >
                          {r}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="mt-4 flex justify-end">
                    <button
                      type="button"
                      className="btn-primary px-4 py-2 text-sm"
                      onClick={() => void submitMatchColumns(pairs)}
                    >
                      Submit Matches
                    </button>
                  </div>
                </Card>
              );
            })()}

            {liveActivity.kind === 'wordcloud' && (
              <div className="space-y-4">
                <Card
                  title={String(liveActivity.content.prompt ?? 'Brainstorming')}
                  actions={<Chip tone="warn">Countdown: {secondsLeft}s remaining</Chip>}
                >
                  <div className="flex gap-2">
                    <input
                      className="flex-1 rounded-md border border-line bg-surface px-3 py-2 text-sm"
                      placeholder="Type a short idea or snapshot…"
                      disabled={liveActivity.status === 'live' && secondsLeft === 0}
                      value={wcInput}
                      onChange={(e) => setWcInput(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn-primary px-4 py-2 text-sm"
                      disabled={liveActivity.status === 'live' && secondsLeft === 0}
                      onClick={() => void submitWordcloud()}
                    >
                      Post Snapshot
                    </button>
                  </div>
                </Card>

                {(secondsLeft === 0 || liveActivity.status !== 'live') && (
                  <Card title="Class Word Cloud & Snapshots">
                    <div className="flex flex-wrap gap-2">
                      {wordCounts.map(([w, count]) => (
                        <span
                          key={w}
                          className="rounded-full bg-accent-soft px-3 py-1 font-medium text-accent"
                          style={{ fontSize: `${Math.min(26, 13 + count * 3)}px` }}
                        >
                          {w} ({count})
                        </span>
                      ))}
                    </div>
                  </Card>
                )}
              </div>
            )}

            {liveActivity.kind === 'youtube' && (
              <Card title={liveActivity.title}>
                <iframe
                  title={liveActivity.title}
                  className="aspect-video w-full rounded-lg border border-line"
                  src={`https://www.youtube.com/embed/${String(liveActivity.content.video_id ?? '')}`}
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                  allowFullScreen
                />
              </Card>
            )}

            {liveActivity.kind === 'ppt' && (
              <Card title={liveActivity.title}>
                <iframe
                  title={liveActivity.title}
                  className="h-[540px] w-full rounded-lg border border-line bg-white"
                  src={String(liveActivity.content.embed_url ?? liveActivity.content.url ?? '')}
                  allowFullScreen
                />
              </Card>
            )}

            {liveActivity.kind === 'pdf' && (
              <Card title={liveActivity.title}>
                {pdfUrl ? (
                  <iframe
                    title={liveActivity.title}
                    className="h-[600px] w-full rounded-lg border border-line bg-white"
                    src={pdfUrl}
                  />
                ) : (
                  <div className="py-12 text-center text-sm text-ink-3">Loading PDF…</div>
                )}
              </Card>
            )}
          </div>
        </div>
      )}
    </StudentShell>
  );
}
