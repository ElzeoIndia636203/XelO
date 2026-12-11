import { useEffect, useMemo, useState } from 'react';
import { Banner, Card, Chip, Empty, Kpis, Loading } from '../../../components/ui';
import { errorMessage } from '../../../lib/errors';
import { formatDateTimeIst } from '../../../lib/format';
import { useLoad } from '../../../lib/hooks';
import { fn, rpc, supabase } from '../../../lib/supabase';
import type {
  Course,
  EngagementActivity,
  EngagementKind,
  EngagementLeaderboardRow,
  EngagementResponse,
  FlashcardItem,
  KahootQuestionItem,
  MatchPairItem,
  Profile,
} from '../../../lib/types';

const KIND_LABELS: Record<EngagementKind, string> = {
  kahoot_quiz: 'Kahoot Quiz',
  flashcards: 'Flashcards',
  match_columns: 'Match Columns',
  wordcloud: 'Brainstorm / Word Cloud',
  youtube: 'YouTube Video',
  ppt: 'PPT Slideshow',
  pdf: 'PDF Viewer',
};

function extractYoutubeId(url: string): string | null {
  const m = url.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/))([A-Za-z0-9_-]{6,})/);
  return m?.[1] ?? null;
}

function toOfficeEmbedUrl(url: string): string {
  if (!url) return '';
  if (url.includes('docs.google.com/presentation') && !url.includes('/embed')) {
    return url.replace(/\/edit.*$/, '/embed?start=false&loop=false&delayms=3000');
  }
  if (url.includes('view.officeapps.live.com')) return url;
  if (/\.(ppt|pptx)(\?|$)/i.test(url)) {
    return `https://view.officeapps.live.com/op/embed.aspx?src=${encodeURIComponent(url)}`;
  }
  return url;
}

export function EngagementsStep({
  course,
  studentProfiles,
  onNotify,
}: {
  course: Course;
  studentProfiles: Profile[];
  onNotify: (msg: string, ok: boolean) => void;
}) {
  const profileMap = useMemo(() => {
    const m = new Map<string, { full_name: string; roll_no: string }>();
    for (const p of studentProfiles) {
      m.set(p.id, { full_name: p.full_name, roll_no: p.roll_no ?? '' });
    }
    return m;
  }, [studentProfiles]);

  const { data: activities, loading, error, reload } = useLoad(async () => {
    const { data, error: err } = await supabase
      .from('engagement_activities')
      .select('*')
      .eq('course_id', course.id)
      .order('created_at', { ascending: false });
    if (err) throw err;
    return (data ?? []) as EngagementActivity[];
  }, [course.id]);

  const [selectedId, setSelectedId] = useState<string>('');
  const [kind, setKind] = useState<EngagementKind>('kahoot_quiz');
  const [title, setTitle] = useState('');
  const [timerSec, setTimerSec] = useState(20);

  // Kahoot builder
  const [aiTopic, setAiTopic] = useState('');
  const [aiDiff, setAiDiff] = useState<'easy' | 'medium' | 'hard'>('medium');
  const [aiCount, setAiCount] = useState(5);
  const [aiBusy, setAiBusy] = useState(false);
  const [quizQuestions, setQuizQuestions] = useState<KahootQuestionItem[]>([
    { prompt: '', options: ['', '', '', ''], correct_index: 0, timer_seconds: 20 },
  ]);

  // Flashcards
  const [cards, setCards] = useState<FlashcardItem[]>([{ front: '', back: '' }]);

  // Match columns
  const [pairs, setPairs] = useState<MatchPairItem[]>([
    { left: '', right: '' },
    { left: '', right: '' },
  ]);

  // Wordcloud
  const [wcPrompt, setWcPrompt] = useState('');

  // Media URLs / PDF upload
  const [mediaUrl, setMediaUrl] = useState('');
  const [pdfUploading, setPdfUploading] = useState(false);
  const [pdfStoragePath, setPdfStoragePath] = useState('');
  const [saving, setSaving] = useState(false);

  // Live monitor state
  const activeActivity = useMemo(
    () => (activities ?? []).find((a) => a.id === selectedId) ?? (activities ?? [])[0] ?? null,
    [activities, selectedId],
  );
  const [responses, setResponses] = useState<EngagementResponse[]>([]);
  const [leaderboard, setLeaderboard] = useState<EngagementLeaderboardRow[]>([]);

  useEffect(() => {
    if (!activeActivity) return;
    let cancelled = false;
    const loadLive = async () => {
      const [{ data: resp }, lb] = await Promise.all([
        supabase
          .from('engagement_responses')
          .select('*')
          .eq('activity_id', activeActivity.id)
          .order('created_at', { ascending: false }),
        activeActivity.kind === 'kahoot_quiz'
          ? rpc<EngagementLeaderboardRow[]>('engagement_leaderboard', { p_activity_id: activeActivity.id }).catch(
              () => [] as EngagementLeaderboardRow[],
            )
          : Promise.resolve([] as EngagementLeaderboardRow[]),
      ]);
      if (!cancelled) {
        setResponses((resp ?? []) as EngagementResponse[]);
        setLeaderboard(lb ?? []);
      }
    };
    void loadLive();
    const timer =
      activeActivity.status === 'live' ? window.setInterval(() => void loadLive(), 3000) : undefined;
    return () => {
      cancelled = true;
      if (timer) window.clearInterval(timer);
    };
  }, [activeActivity]);

  const handleGenerateQuiz = async () => {
    if (!aiTopic.trim()) {
      onNotify('Enter a topic for AI quiz generation.', false);
      return;
    }
    setAiBusy(true);
    try {
      const res = await fn<{ questions: KahootQuestionItem[] }>('ai-generate', {
        kind: 'engagement_quiz',
        course_id: course.id,
        topic: aiTopic.trim(),
        difficulty: aiDiff,
        count: aiCount,
        timer_seconds: timerSec,
      });
      setQuizQuestions(res.questions ?? []);
      if (!title.trim()) setTitle(`${aiTopic.trim()} (${aiDiff})`);
      onNotify(`Generated ${res.questions?.length ?? 0} quiz questions.`, true);
    } catch (e) {
      onNotify(errorMessage(e), false);
    } finally {
      setAiBusy(false);
    }
  };

  const handlePdfUpload = async (file: File | undefined) => {
    if (!file) return;
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      onNotify('Please upload a PDF file.', false);
      return;
    }
    setPdfUploading(true);
    try {
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
      const path = `${course.id}/engagements/${Date.now()}-${safeName}`;
      const { error: upErr } = await supabase.storage
        .from('class-files')
        .upload(path, file, { contentType: 'application/pdf', upsert: false });
      if (upErr) throw upErr;
      setPdfStoragePath(path);
      if (!title.trim()) setTitle(file.name.replace(/\.pdf$/i, ''));
      onNotify('PDF uploaded.', true);
    } catch (e) {
      onNotify(errorMessage(e), false);
    } finally {
      setPdfUploading(false);
    }
  };

  const handleCreate = async () => {
    if (!title.trim()) {
      onNotify('Enter a title for the engagement activity.', false);
      return;
    }
    let content: Record<string, unknown> = {};
    if (kind === 'kahoot_quiz') {
      const valid = quizQuestions.filter((q) => q.prompt.trim() && q.options.filter((o) => o.trim()).length >= 2);
      if (valid.length === 0) {
        onNotify('Add or generate at least 1 quiz question.', false);
        return;
      }
      content = { questions: valid };
    } else if (kind === 'flashcards') {
      const valid = cards.filter((c) => c.front.trim() && c.back.trim());
      if (valid.length === 0) {
        onNotify('Add at least 1 flashcard with front and back.', false);
        return;
      }
      content = { cards: valid };
    } else if (kind === 'match_columns') {
      const valid = pairs.filter((p) => p.left.trim() && p.right.trim());
      if (valid.length < 2) {
        onNotify('Add at least 2 matching pairs.', false);
        return;
      }
      content = { pairs: valid };
    } else if (kind === 'wordcloud') {
      if (!wcPrompt.trim()) {
        onNotify('Enter a brainstorming prompt.', false);
        return;
      }
      content = { prompt: wcPrompt.trim() };
    } else if (kind === 'youtube') {
      const vid = extractYoutubeId(mediaUrl.trim());
      if (!vid) {
        onNotify('Enter a valid YouTube URL.', false);
        return;
      }
      content = { url: mediaUrl.trim(), video_id: vid };
    } else if (kind === 'ppt') {
      if (!mediaUrl.trim()) {
        onNotify('Enter a PowerPoint / Google Slides URL.', false);
        return;
      }
      content = { url: mediaUrl.trim(), embed_url: toOfficeEmbedUrl(mediaUrl.trim()) };
    } else if (kind === 'pdf') {
      if (!pdfStoragePath && !mediaUrl.trim()) {
        onNotify('Upload a PDF or provide a PDF URL.', false);
        return;
      }
      content = { storage_path: pdfStoragePath || null, url: mediaUrl.trim() || null };
    }

    setSaving(true);
    try {
      const { data: userRes } = await supabase.auth.getUser();
      const { data: inserted, error: insErr } = await supabase
        .from('engagement_activities')
        .insert({
          course_id: course.id,
          created_by: userRes.user?.id,
          title: title.trim(),
          kind,
          status: 'draft',
          timer_seconds: timerSec,
          content,
        })
        .select('*')
        .single();
      if (insErr) throw insErr;
      setTitle('');
      setSelectedId((inserted as EngagementActivity).id);
      onNotify('Engagement activity created.', true);
      reload();
    } catch (e) {
      onNotify(errorMessage(e), false);
    } finally {
      setSaving(false);
    }
  };

  const updateActivityStatus = async (
    act: EngagementActivity,
    patch: Partial<Pick<EngagementActivity, 'status' | 'current_question_index' | 'question_started_at'>>,
  ) => {
    try {
      const { error: upErr } = await supabase
        .from('engagement_activities')
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq('id', act.id);
      if (upErr) throw upErr;
      onNotify(`Activity updated (${patch.status ?? 'next question'}).`, true);
      reload();
    } catch (e) {
      onNotify(errorMessage(e), false);
    }
  };

  const wordCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of responses) {
      const text = String((r.answer_json as { text?: string })?.text ?? '').trim();
      if (!text) continue;
      for (const word of text.split(/\s+/)) {
        const clean = word.toLowerCase().replace(/[^a-z0-9-_]/g, '');
        if (clean.length >= 2) {
          counts.set(clean, (counts.get(clean) ?? 0) + 1);
        }
      }
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 40);
  }, [responses]);

  if (loading && !activities) return <Loading label="Loading engagements…" />;
  if (error) return <Banner tone="err">{errorMessage(error)}</Banner>;

  const list = activities ?? [];

  return (
    <div className="space-y-4">
      <Kpis
        items={[
          { label: 'Total activities', value: list.length },
          { label: 'Live now', value: list.filter((a) => a.status === 'live').length },
          { label: 'Completed', value: list.filter((a) => a.status === 'completed').length },
        ]}
      />

      <Card title="Create engagement activity">
        <p className="mb-3 text-xs text-ink-3">
          Students entering a live engagement are locked in full-screen until you mark it completed or close it.
        </p>
        <div className="grid gap-3 md:grid-cols-3">
          <div>
            <label className="text-xs font-medium text-ink-2">Activity type</label>
            <select
              className="mt-1 w-full rounded-md border border-line bg-surface px-3 py-2 text-sm"
              value={kind}
              onChange={(e) => setKind(e.target.value as EngagementKind)}
            >
              {(Object.keys(KIND_LABELS) as EngagementKind[]).map((k) => (
                <option key={k} value={k}>
                  {KIND_LABELS[k]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-xs font-medium text-ink-2">Activity title</label>
            <input
              className="mt-1 w-full rounded-md border border-line bg-surface px-3 py-2 text-sm"
              placeholder="e.g. Stacks & Queues Rapid Quiz"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>
          <div>
            <label className="text-xs font-medium text-ink-2">Timer (seconds)</label>
            <input
              type="number"
              min={10}
              max={600}
              className="mt-1 w-full rounded-md border border-line bg-surface px-3 py-2 text-sm"
              value={timerSec}
              onChange={(e) => setTimerSec(Number(e.target.value) || 20)}
            />
          </div>
        </div>

        {kind === 'kahoot_quiz' && (
          <div className="mt-4 space-y-3 rounded-lg border border-line bg-surface-2 p-3">
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-[200px] flex-1">
                <label className="text-xs font-medium text-ink-2">AI Topic</label>
                <input
                  className="mt-1 w-full rounded-md border border-line bg-surface px-3 py-1.5 text-sm"
                  placeholder="e.g. Binary Search Trees"
                  value={aiTopic}
                  onChange={(e) => setAiTopic(e.target.value)}
                />
              </div>
              <div>
                <label className="text-xs font-medium text-ink-2">Difficulty</label>
                <select
                  className="mt-1 block rounded-md border border-line bg-surface px-3 py-1.5 text-sm"
                  value={aiDiff}
                  onChange={(e) => setAiDiff(e.target.value as 'easy' | 'medium' | 'hard')}
                >
                  <option value="easy">Easy</option>
                  <option value="medium">Medium</option>
                  <option value="hard">Hard</option>
                </select>
              </div>
              <div>
                <label className="text-xs font-medium text-ink-2">Questions</label>
                <input
                  type="number"
                  min={1}
                  max={25}
                  className="mt-1 w-20 rounded-md border border-line bg-surface px-2 py-1.5 text-sm"
                  value={aiCount}
                  onChange={(e) => setAiCount(Math.max(1, Math.min(25, Number(e.target.value) || 5)))}
                />
              </div>
              <button
                type="button"
                className="btn-primary px-3 py-1.5 text-xs"
                disabled={aiBusy}
                onClick={handleGenerateQuiz}
              >
                {aiBusy ? 'Generating…' : 'Assist: Generate Quiz'}
              </button>
            </div>

            <div className="space-y-2">
              {quizQuestions.map((q, idx) => (
                <div key={idx} className="rounded-md border border-line bg-surface p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-ink-2">Question {idx + 1}</span>
                    {quizQuestions.length > 1 && (
                      <button
                        type="button"
                        className="text-xs text-danger"
                        onClick={() => setQuizQuestions(quizQuestions.filter((_, i) => i !== idx))}
                      >
                        Remove
                      </button>
                    )}
                  </div>
                  <input
                    className="w-full rounded border border-line bg-surface px-2.5 py-1.5 text-sm"
                    placeholder="Question prompt"
                    value={q.prompt}
                    onChange={(e) => {
                      const next = [...quizQuestions];
                      next[idx] = { ...q, prompt: e.target.value };
                      setQuizQuestions(next);
                    }}
                  />
                  <div className="grid gap-2 md:grid-cols-2">
                    {q.options.map((opt, oi) => (
                      <div key={oi} className="flex items-center gap-2">
                        <input
                          type="radio"
                          name={`correct-${idx}`}
                          checked={q.correct_index === oi}
                          onChange={() => {
                            const next = [...quizQuestions];
                            next[idx] = { ...q, correct_index: oi };
                            setQuizQuestions(next);
                          }}
                        />
                        <input
                          className="flex-1 rounded border border-line bg-surface px-2 py-1 text-xs"
                          placeholder={`Option ${oi + 1}`}
                          value={opt}
                          onChange={(e) => {
                            const next = [...quizQuestions];
                            const opts = [...q.options];
                            opts[oi] = e.target.value;
                            next[idx] = { ...q, options: opts };
                            setQuizQuestions(next);
                          }}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              ))}
              <button
                type="button"
                className="btn-ghost text-xs"
                onClick={() =>
                  setQuizQuestions([
                    ...quizQuestions,
                    { prompt: '', options: ['', '', '', ''], correct_index: 0, timer_seconds: timerSec },
                  ])
                }
              >
                + Add Question
              </button>
            </div>
          </div>
        )}

        {kind === 'flashcards' && (
          <div className="mt-4 space-y-2 rounded-lg border border-line bg-surface-2 p-3">
            {cards.map((c, idx) => (
              <div key={idx} className="grid gap-2 md:grid-cols-[1fr_1fr_auto]">
                <input
                  className="rounded border border-line bg-surface px-2.5 py-1.5 text-sm"
                  placeholder="Front (term / question)"
                  value={c.front}
                  onChange={(e) => {
                    const next = [...cards];
                    next[idx] = { ...c, front: e.target.value };
                    setCards(next);
                  }}
                />
                <input
                  className="rounded border border-line bg-surface px-2.5 py-1.5 text-sm"
                  placeholder="Back (definition / answer)"
                  value={c.back}
                  onChange={(e) => {
                    const next = [...cards];
                    next[idx] = { ...c, back: e.target.value };
                    setCards(next);
                  }}
                />
                <button
                  type="button"
                  className="btn-ghost text-xs text-danger"
                  onClick={() => setCards(cards.filter((_, i) => i !== idx))}
                >
                  Remove
                </button>
              </div>
            ))}
            <button
              type="button"
              className="btn-ghost text-xs"
              onClick={() => setCards([...cards, { front: '', back: '' }])}
            >
              + Add Flashcard
            </button>
          </div>
        )}

        {kind === 'match_columns' && (
          <div className="mt-4 space-y-2 rounded-lg border border-line bg-surface-2 p-3">
            {pairs.map((p, idx) => (
              <div key={idx} className="grid gap-2 md:grid-cols-[1fr_1fr_auto]">
                <input
                  className="rounded border border-line bg-surface px-2.5 py-1.5 text-sm"
                  placeholder="Column A item"
                  value={p.left}
                  onChange={(e) => {
                    const next = [...pairs];
                    next[idx] = { ...p, left: e.target.value };
                    setPairs(next);
                  }}
                />
                <input
                  className="rounded border border-line bg-surface px-2.5 py-1.5 text-sm"
                  placeholder="Column B matching item"
                  value={p.right}
                  onChange={(e) => {
                    const next = [...pairs];
                    next[idx] = { ...p, right: e.target.value };
                    setPairs(next);
                  }}
                />
                <button
                  type="button"
                  className="btn-ghost text-xs text-danger"
                  onClick={() => setPairs(pairs.filter((_, i) => i !== idx))}
                >
                  Remove
                </button>
              </div>
            ))}
            <button
              type="button"
              className="btn-ghost text-xs"
              onClick={() => setPairs([...pairs, { left: '', right: '' }])}
            >
              + Add Pair
            </button>
          </div>
        )}

        {kind === 'wordcloud' && (
          <div className="mt-4 rounded-lg border border-line bg-surface-2 p-3">
            <label className="text-xs font-medium text-ink-2">Brainstorming Prompt</label>
            <textarea
              rows={2}
              className="mt-1 w-full rounded border border-line bg-surface px-3 py-2 text-sm"
              placeholder="e.g. Name one real-world use case of Hash Tables in 1-3 words..."
              value={wcPrompt}
              onChange={(e) => setWcPrompt(e.target.value)}
            />
          </div>
        )}

        {(kind === 'youtube' || kind === 'ppt') && (
          <div className="mt-4 rounded-lg border border-line bg-surface-2 p-3">
            <label className="text-xs font-medium text-ink-2">
              {kind === 'youtube' ? 'YouTube Video URL' : 'PowerPoint / Google Slides / OneDrive URL'}
            </label>
            <input
              className="mt-1 w-full rounded border border-line bg-surface px-3 py-2 text-sm"
              placeholder={
                kind === 'youtube'
                  ? 'https://www.youtube.com/watch?v=...'
                  : 'https://docs.google.com/presentation/d/.../edit'
              }
              value={mediaUrl}
              onChange={(e) => setMediaUrl(e.target.value)}
            />
          </div>
        )}

        {kind === 'pdf' && (
          <div className="mt-4 space-y-2 rounded-lg border border-line bg-surface-2 p-3">
            <label className="text-xs font-medium text-ink-2">Upload PDF (or paste PDF URL)</label>
            <div className="flex flex-wrap items-center gap-3">
              <input
                type="file"
                accept="application/pdf,.pdf"
                disabled={pdfUploading}
                onChange={(e) => void handlePdfUpload(e.target.files?.[0])}
              />
              {pdfUploading && <span className="text-xs text-ink-3">Uploading…</span>}
              {pdfStoragePath && <Chip tone="good">Uploaded: {pdfStoragePath.split('/').pop()}</Chip>}
            </div>
            <input
              className="w-full rounded border border-line bg-surface px-3 py-1.5 text-sm"
              placeholder="Optional external PDF URL"
              value={mediaUrl}
              onChange={(e) => setMediaUrl(e.target.value)}
            />
          </div>
        )}

        <div className="mt-4 flex justify-end">
          <button type="button" className="btn-primary px-4 py-2 text-sm" disabled={saving} onClick={handleCreate}>
            {saving ? 'Saving…' : 'Create Activity'}
          </button>
        </div>
      </Card>

      {list.length === 0 ? (
        <Empty title="No engagements yet" body="Create a Kahoot quiz, flashcards, brainstorm, or media activity above." />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
          <Card title="Activities">
            <div className="space-y-2">
              {list.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => setSelectedId(a.id)}
                  className={`w-full rounded-lg border p-3 text-left transition ${
                    activeActivity?.id === a.id
                      ? 'border-accent bg-accent-soft/20'
                      : 'border-line bg-surface hover:bg-surface-2'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-ink">{a.title}</span>
                    <Chip tone={a.status === 'live' ? 'good' : a.status === 'completed' ? 'neutral' : 'warn'}>
                      {a.status}
                    </Chip>
                  </div>
                  <div className="mt-1 text-xs text-ink-3">
                    {KIND_LABELS[a.kind]} · {formatDateTimeIst(a.created_at)}
                  </div>
                </button>
              ))}
            </div>
          </Card>

          {activeActivity && (
            <Card
              title={activeActivity.title}
              actions={<Chip tone={activeActivity.status === 'live' ? 'good' : 'neutral'}>{KIND_LABELS[activeActivity.kind]} · {activeActivity.status}</Chip>}
            >
              <div className="flex flex-wrap gap-2">
                {activeActivity.status !== 'live' && (
                  <button
                    type="button"
                    className="btn-primary px-3 py-1.5 text-xs"
                    onClick={() =>
                      void updateActivityStatus(activeActivity, {
                        status: 'live',
                        current_question_index: 0,
                        question_started_at: new Date().toISOString(),
                      })
                    }
                  >
                    Launch Live (Lock Student Fullscreen)
                  </button>
                )}
                {activeActivity.status === 'live' && activeActivity.kind === 'kahoot_quiz' && (
                  <button
                    type="button"
                    className="btn-primary px-3 py-1.5 text-xs"
                    onClick={() => {
                      const qs = (activeActivity.content.questions as KahootQuestionItem[] | undefined) ?? [];
                      const nextIdx = activeActivity.current_question_index + 1;
                      if (nextIdx >= qs.length) {
                        void updateActivityStatus(activeActivity, { status: 'completed' });
                      } else {
                        void updateActivityStatus(activeActivity, {
                          current_question_index: nextIdx,
                          question_started_at: new Date().toISOString(),
                        });
                      }
                    }}
                  >
                    Next Question ({activeActivity.current_question_index + 1}/
                    {((activeActivity.content.questions as KahootQuestionItem[] | undefined) ?? []).length})
                  </button>
                )}
                {activeActivity.status === 'live' && (
                  <>
                    <button
                      type="button"
                      className="btn-ghost border border-line px-3 py-1.5 text-xs"
                      onClick={() => void updateActivityStatus(activeActivity, { status: 'completed' })}
                    >
                      Mark Completed (Unlock Students)
                    </button>
                    <button
                      type="button"
                      className="btn-ghost border border-line px-3 py-1.5 text-xs text-danger"
                      onClick={() => void updateActivityStatus(activeActivity, { status: 'closed' })}
                    >
                      Close Activity
                    </button>
                  </>
                )}
              </div>

              {activeActivity.kind === 'kahoot_quiz' && (
                <div className="mt-4 space-y-3">
                  <div className="text-xs font-semibold uppercase tracking-wide text-ink-3">
                    Live Leaderboard ({leaderboard.length} participants)
                  </div>
                  {leaderboard.length === 0 ? (
                    <div className="text-sm text-ink-3">Waiting for student responses…</div>
                  ) : (
                    <div className="divide-y divide-line rounded-lg border border-line">
                      {leaderboard.map((row, idx) => (
                        <div key={row.student_id} className="flex items-center justify-between px-3 py-2 text-sm">
                          <span>
                            <strong>#{idx + 1}</strong> {row.full_name} ({row.roll_no})
                          </span>
                          <span className="font-mono text-xs">
                            {row.total_points} pts · {row.correct_count} correct
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {activeActivity.kind === 'wordcloud' && (
                <div className="mt-4 space-y-4">
                  <div className="rounded-lg border border-line bg-surface-2 p-3 text-sm font-medium">
                    Prompt: {String(activeActivity.content.prompt ?? '')}
                  </div>
                  <div>
                    <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-3">
                      Word Cloud ({wordCounts.length} terms · {responses.length} snapshots)
                    </div>
                    <div className="flex flex-wrap gap-2 rounded-lg border border-line bg-surface p-4">
                      {wordCounts.length === 0 ? (
                        <span className="text-sm text-ink-3">No brainstorming snapshots submitted yet.</span>
                      ) : (
                        wordCounts.map(([word, count]) => (
                          <span
                            key={word}
                            className="rounded-full bg-accent-soft px-3 py-1 font-medium text-accent"
                            style={{ fontSize: `${Math.min(28, 13 + count * 3)}px` }}
                          >
                            {word} ({count})
                          </span>
                        ))
                      )}
                    </div>
                  </div>
                  <div className="grid gap-2 md:grid-cols-2">
                    {responses.map((r) => {
                      const prof = profileMap.get(r.student_id);
                      return (
                        <div key={r.id} className="rounded-md border border-line bg-surface p-2.5 text-sm">
                          <div className="text-xs font-medium text-ink-3">
                            {prof?.full_name ?? 'Student'} {prof?.roll_no ? `(${prof.roll_no})` : ''}
                          </div>
                          <div className="mt-1">{String((r.answer_json as { text?: string })?.text ?? '')}</div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {(activeActivity.kind === 'flashcards' ||
                activeActivity.kind === 'match_columns' ||
                activeActivity.kind === 'youtube' ||
                activeActivity.kind === 'ppt' ||
                activeActivity.kind === 'pdf') && (
                <div className="mt-4 text-sm text-ink-2">
                  Responses / completions recorded: <strong>{responses.length}</strong>
                </div>
              )}
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
