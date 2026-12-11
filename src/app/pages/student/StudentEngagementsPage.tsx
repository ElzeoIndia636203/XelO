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
    const body = <Loading label="Loading engagements…" />;
    return embeddedCourseId ? body : <StudentShell activeTab="acad">{body}</StudentShell>;
  }

  if (error) {
    const body = <Banner tone="err">{errorMessage(error)}</Banner>;
    return embeddedCourseId ? body : <StudentShell activeTab="acad">{body}</StudentShell>;
  }

  const activities = data?.activities ?? [];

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

        {activities.length === 0 ? (
          <Empty
            title="No engagements available"
            body="When your faculty launches a Kahoot quiz, flashcards, brainstorm, or media activity, it will appear here."
          />
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(270px, 1fr))', gap: 14 }}>
            {activities.map((a) => {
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
              <Chip tone="warn">Locked until faculty closes</Chip>
            )}
          </div>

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

          <div style={{ maxWidth: 960, width: '100%', margin: '0 auto', flex: 1 }}>
            {liveActivity.kind === 'kahoot_quiz' && (() => {
              const qs = (liveActivity.content.questions as KahootQuestionItem[] | undefined) ?? [];
              const qIdx = liveActivity.current_question_index;
              const q = qs[qIdx];
              const answered = answeredQs.has(qIdx);
              return (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                  {q ? (
                    <Card
                      title={`Question ${qIdx + 1} of ${qs.length}`}
                      actions={
                        <Chip tone={liveActivity.status === 'live' ? 'warn' : 'good'}>
                          {liveActivity.status === 'live' ? `Time left: ${secondsLeft}s` : 'Quiz finished'}
                        </Chip>
                      }
                    >
                      <div style={{ fontSize: 18, fontWeight: 600 }}>{q.prompt}</div>
                      <div
                        style={{
                          marginTop: 16,
                          display: 'grid',
                          gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
                          gap: 10,
                        }}
                      >
                        {q.options.map((opt, oi) => (
                          <button
                            key={oi}
                            type="button"
                            disabled={answered || (liveActivity.status === 'live' && secondsLeft === 0)}
                            onClick={() => void submitKahootAnswer(qIdx, oi, q)}
                            style={{
                              padding: 16,
                              borderRadius: 10,
                              textAlign: 'left',
                              fontSize: 14,
                              fontWeight: 500,
                              cursor: 'pointer',
                              border:
                                answered && oi === q.correct_index
                                  ? '2px solid var(--good)'
                                  : '1px solid var(--line)',
                              background:
                                answered && oi === q.correct_index ? 'rgba(16, 185, 129, 0.1)' : 'var(--surface)',
                            }}
                          >
                            {opt}
                          </button>
                        ))}
                      </div>
                      {answered && (
                        <div style={{ marginTop: 12, fontSize: 13, fontWeight: 600, color: 'var(--accent)' }}>
                          Answer recorded! Waiting for next question or leaderboard…
                        </div>
                      )}
                    </Card>
                  ) : null}

                  <Card title="Leaderboard">
                    {leaderboard.length === 0 ? (
                      <div style={{ fontSize: 13, color: 'var(--muted)' }}>
                        Scores will appear here as students answer.
                      </div>
                    ) : (
                      <table>
                        <thead>
                          <tr>
                            <th>Rank</th>
                            <th>Student</th>
                            <th style={{ textAlign: 'right' }}>Points</th>
                          </tr>
                        </thead>
                        <tbody>
                          {leaderboard.map((row, idx) => (
                            <tr key={row.student_id}>
                              <td className="mono">#{idx + 1}</td>
                              <td>{row.full_name} ({row.roll_no})</td>
                              <td className="mono" style={{ textAlign: 'right' }}>{row.total_points} pts</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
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

            {liveActivity.kind === 'youtube' && (
              <Card title={liveActivity.title}>
                <iframe
                  title={liveActivity.title}
                  style={{ width: '100%', aspectRatio: '16 / 9', borderRadius: 8, border: '1px solid var(--line)' }}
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
                  style={{ width: '100%', height: 540, borderRadius: 8, border: '1px solid var(--line)', background: '#fff' }}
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
                    style={{ width: '100%', height: 600, borderRadius: 8, border: '1px solid var(--line)', background: '#fff' }}
                    src={pdfUrl}
                  />
                ) : (
                  <div style={{ padding: 40, textAlign: 'center', color: 'var(--muted)' }}>Loading PDF…</div>
                )}
              </Card>
            )}
          </div>
        </div>
      )}
    </>
  );

  return embeddedCourseId ? mainContent : <StudentShell activeTab="acad">{mainContent}</StudentShell>;
}
