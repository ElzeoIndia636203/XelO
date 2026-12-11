import { useEffect, useMemo, useRef, useState } from 'react';
import { Banner, Card, Chip, Empty, Kpis, Loading } from '../../../components/ui';
import { downloadCsv } from '../../../lib/csv';
import { errorMessage } from '../../../lib/errors';
import { formatDateTimeIst } from '../../../lib/format';
import { useLoad } from '../../../lib/hooks';
import { renderAnnotationStrokes, useFacultyBroadcast, type AnnotationStroke } from '../../../lib/liveMeet';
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
  kahoot_quiz: 'Live Quiz',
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
  const driveMatch = url.match(/drive\.google\.com\/file\/d\/([^/]+)/);
  if (driveMatch?.[1]) {
    return `https://drive.google.com/file/d/${driveMatch[1]}/preview`;
  }
  if (url.includes('view.officeapps.live.com')) return url;
  if (/\.(ppt|pptx)(\?|$)/i.test(url)) {
    return `https://view.officeapps.live.com/op/embed.aspx?src=${encodeURIComponent(url)}`;
  }
  return url;
}

const subBoxStyle: React.CSSProperties = {
  marginTop: 14,
  padding: 14,
  borderRadius: 12,
  border: '1px solid var(--border)',
  background: 'var(--surface-alt)',
  color: 'var(--ink)',
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
};

function stageBtn(active = false, tone: 'default' | 'teal' | 'primary' | 'danger' | 'ghost' = 'default'): React.CSSProperties {
  const base: React.CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    height: 32,
    padding: '0 12px',
    borderRadius: 999,
    fontSize: 12,
    fontWeight: 500,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    border: '1px solid rgba(255,255,255,0.16)',
    background: 'rgba(255,255,255,0.08)',
    color: '#F1F5F9',
    transition: 'background-color 150ms ease, border-color 150ms ease',
  };
  if (tone === 'primary' || active) {
    return {
      ...base,
      background: tone === 'teal' ? '#0E5E52' : '#2563EB',
      borderColor: tone === 'teal' ? 'rgba(52,211,153,0.45)' : 'rgba(96,165,250,0.55)',
      color: '#FFFFFF',
    };
  }
  if (tone === 'teal') {
    return {
      ...base,
      background: '#0E5E52',
      borderColor: 'rgba(52,211,153,0.4)',
      color: '#FFFFFF',
    };
  }
  if (tone === 'danger') {
    return {
      ...base,
      background: 'rgba(185, 28, 28, 0.85)',
      borderColor: 'rgba(248, 113, 113, 0.45)',
      color: '#FFFFFF',
    };
  }
  if (tone === 'ghost') {
    return {
      ...base,
      background: 'transparent',
      borderColor: 'rgba(255,255,255,0.12)',
      color: '#CBD5E1',
    };
  }
  return base;
}

const stageCardStyle: React.CSSProperties = {
  padding: 12,
  borderRadius: 12,
  background: 'rgba(255,255,255,0.05)',
  border: '1px solid rgba(255,255,255,0.1)',
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
};

const stageInputStyle: React.CSSProperties = {
  width: '100%',
  padding: '8px 10px',
  borderRadius: 10,
  border: '1px solid rgba(255,255,255,0.16)',
  background: 'rgba(15, 23, 42, 0.72)',
  color: '#F8FAFC',
  fontSize: 12.5,
  lineHeight: 1.45,
  outline: 'none',
};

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
  const [pptUploading, setPptUploading] = useState(false);
  const [pptStoragePath, setPptStoragePath] = useState('');
  const [saving, setSaving] = useState(false);

  // Live monitor state
  const activeActivity = useMemo(
    () => (activities ?? []).find((a) => a.id === selectedId) ?? (activities ?? [])[0] ?? null,
    [activities, selectedId],
  );
  const [responses, setResponses] = useState<EngagementResponse[]>([]);
  const [attRecords, setAttRecords] = useState<
    Array<{
      student_id: string;
      status: 'present' | 'left_early' | 'absent';
      joined_at: string;
      left_at: string | null;
    }>
  >([]);
  const [leaderboard, setLeaderboard] = useState<EngagementLeaderboardRow[]>([]);
  const meet = useFacultyBroadcast(activeActivity?.id ?? null, activeActivity?.status === 'live');
  const [presenterStageOpen, setPresenterStageOpen] = useState(false);
  const [showCompletedPreview, setShowCompletedPreview] = useState(false);
  const [facultyPdfUrl, setFacultyPdfUrl] = useState('');
  const [facultyPptUrl, setFacultyPptUrl] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editUrl, setEditUrl] = useState('');
  const [editPrompt, setEditPrompt] = useState('');
  const [editTimer, setEditTimer] = useState(20);
  const [savingEdit, setSavingEdit] = useState(false);
  const [drawTool, setDrawTool] = useState<'none' | 'pen' | 'highlighter' | 'eraser' | 'laser'>('none');
  const [drawColor, setDrawColor] = useState('#EF4444');
  const [strokesHistory, setStrokesHistory] = useState<AnnotationStroke[]>([]);
  const [redoStack, setRedoStack] = useState<AnnotationStroke[]>([]);
  const [whiteboardOpen, setWhiteboardOpen] = useState(false);
  const [stageTab, setStageTab] = useState<'controls' | 'people' | 'attendance'>('controls');
  const [classTimerLeft, setClassTimerLeft] = useState<number | null>(null);
  const [pollPrompt, setPollPrompt] = useState('Did you understand this concept?');
  const drawCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const activePointsRef = useRef<Array<{ x: number; y: number }>>([]);
  const isDrawingRef = useRef(false);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const stageVideoRef = useRef<HTMLVideoElement | null>(null);

  const handleUndo = () => {
    if (strokesHistory.length === 0) return;
    const popped = strokesHistory[strokesHistory.length - 1]!;
    const next = strokesHistory.slice(0, -1);
    setStrokesHistory(next);
    setRedoStack((r) => [...r, popped]);
    if (drawCanvasRef.current) renderAnnotationStrokes(drawCanvasRef.current, next);
    meet.syncAnnotations(next);
  };

  const handleRedo = () => {
    if (redoStack.length === 0) return;
    const popped = redoStack[redoStack.length - 1]!;
    const next = [...strokesHistory, popped];
    setRedoStack((r) => r.slice(0, -1));
    setStrokesHistory(next);
    if (drawCanvasRef.current) renderAnnotationStrokes(drawCanvasRef.current, next);
    meet.syncAnnotations(next);
  };

  const handleClearInk = () => {
    setStrokesHistory([]);
    setRedoStack([]);
    const c = drawCanvasRef.current;
    if (c) c.getContext('2d')?.clearRect(0, 0, c.width, c.height);
    meet.clearAnnotations();
  };

  useEffect(() => {
    if (classTimerLeft === null || classTimerLeft <= 0) return;
    const t = window.setInterval(() => {
      setClassTimerLeft((s) => (s !== null && s > 1 ? s - 1 : 0));
    }, 1000);
    return () => window.clearInterval(t);
  }, [classTimerLeft]);

  const attendanceSummary = useMemo(() => {
    const tableMap = new Map<
      string,
      { status: 'present' | 'left_early' | 'absent'; joined_at: string; left_at: string | null }
    >();
    for (const a of attRecords) {
      tableMap.set(a.student_id, a);
    }
    const joinedMap = new Map<string, string>();
    const leftEarlyMap = new Map<string, string>();
    for (const r of responses) {
      if (r.question_index === -1) joinedMap.set(r.student_id, r.created_at);
      if (r.question_index === -2) leftEarlyMap.set(r.student_id, r.created_at);
    }
    const raisedSet = new Set(meet.raisedHands.map((h) => h.studentId));
    const rows = studentProfiles.map((p) => {
      const rec = tableMap.get(p.id);
      const liveConnected =
        activeActivity?.status === 'live' &&
        (meet.connectedStudentIds.has(p.id) ||
          raisedSet.has(p.id) ||
          meet.studentStreams.has(p.id));
      const joinedAt = rec?.joined_at ?? joinedMap.get(p.id) ?? null;
      const leftAt = rec?.left_at ?? leftEarlyMap.get(p.id) ?? null;
      const isLeftEarly = rec?.status === 'left_early' || Boolean(leftEarlyMap.get(p.id));
      const isPresent =
        !isLeftEarly &&
        (rec?.status === 'present' || Boolean(joinedMap.get(p.id)) || liveConnected);
      const status: 'Present' | 'Absent (Left early)' | 'Absent' | 'Not joined' = isLeftEarly
        ? 'Absent (Left early)'
        : isPresent
          ? 'Present'
          : activeActivity?.status === 'live'
            ? 'Not joined'
            : 'Absent';
      return { id: p.id, name: p.full_name, roll: p.roll_no ?? '', status, joinedAt, leftAt };
    });
    const presentCount = rows.filter((r) => r.status === 'Present').length;
    const absentCount = rows.filter((r) => r.status.startsWith('Absent')).length;
    return { rows, presentCount, absentCount };
  }, [
    attRecords,
    responses,
    studentProfiles,
    activeActivity?.status,
    meet.connectedStudentIds,
    meet.raisedHands,
    meet.studentStreams,
  ]);

  useEffect(() => {
    if (localVideoRef.current) {
      localVideoRef.current.srcObject = meet.localStream;
    }
    if (stageVideoRef.current) {
      stageVideoRef.current.srcObject = meet.localStream;
    }
  }, [meet.localStream, presenterStageOpen]);

  const activeId = activeActivity?.id ?? '';
  const activeKind = activeActivity?.kind ?? '';
  const activeStoragePath = String(activeActivity?.content?.storage_path ?? '');
  const activeDirectUrl = String(activeActivity?.content?.embed_url ?? activeActivity?.content?.url ?? '');

  useEffect(() => {
    let cancelled = false;
    if (!activeId || (activeKind !== 'pdf' && activeKind !== 'ppt')) {
      Promise.resolve().then(() => {
        if (!cancelled) {
          setFacultyPdfUrl('');
          setFacultyPptUrl('');
        }
      });
      return () => {
        cancelled = true;
      };
    }
    if (activeKind === 'pdf') {
      if (activeStoragePath) {
        supabase.storage
          .from('class-files')
          .createSignedUrl(activeStoragePath, 3600)
          .then(({ data: signed }) => {
            if (!cancelled) setFacultyPdfUrl(signed?.signedUrl ?? activeDirectUrl);
          });
      } else {
        Promise.resolve().then(() => {
          if (!cancelled) setFacultyPdfUrl(activeDirectUrl);
        });
      }
    } else if (activeKind === 'ppt') {
      if (activeStoragePath) {
        supabase.storage
          .from('class-files')
          .createSignedUrl(activeStoragePath, 3600)
          .then(({ data: signed }) => {
            const url = signed?.signedUrl
              ? `https://view.officeapps.live.com/op/embed.aspx?src=${encodeURIComponent(signed.signedUrl)}`
              : toOfficeEmbedUrl(activeDirectUrl);
            if (!cancelled) setFacultyPptUrl(url);
          });
      } else {
        Promise.resolve().then(() => {
          if (!cancelled) setFacultyPptUrl(toOfficeEmbedUrl(activeDirectUrl));
        });
      }
    }
    return () => {
      cancelled = true;
    };
  }, [activeId, activeKind, activeStoragePath, activeDirectUrl]);

  useEffect(() => {
    if (!activeActivity) return;
    let cancelled = false;
    const loadLive = async () => {
      const [{ data: resp }, { data: att }, lb] = await Promise.all([
        supabase
          .from('engagement_responses')
          .select('*')
          .eq('activity_id', activeActivity.id)
          .order('created_at', { ascending: false }),
        supabase
          .from('engagement_attendance')
          .select('student_id, status, joined_at, left_at')
          .eq('activity_id', activeActivity.id),
        activeActivity.kind === 'kahoot_quiz'
          ? rpc<EngagementLeaderboardRow[]>('engagement_leaderboard', { p_activity_id: activeActivity.id }).catch(
              () => [] as EngagementLeaderboardRow[],
            )
          : Promise.resolve([] as EngagementLeaderboardRow[]),
      ]);
      if (!cancelled) {
        setResponses((resp ?? []) as EngagementResponse[]);
        setAttRecords(
          (att ?? []) as Array<{
            student_id: string;
            status: 'present' | 'left_early' | 'absent';
            joined_at: string;
            left_at: string | null;
          }>,
        );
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

  const handlePptUpload = async (file: File | undefined) => {
    if (!file) return;
    if (!/\.(ppt|pptx)$/i.test(file.name)) {
      onNotify('Please upload a .ppt or .pptx file.', false);
      return;
    }
    setPptUploading(true);
    try {
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
      const path = `${course.id}/engagements/${Date.now()}-${safeName}`;
      const { error: upErr } = await supabase.storage.from('class-files').upload(path, file, {
        contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        upsert: false,
      });
      if (upErr) throw upErr;
      setPptStoragePath(path);
      if (!title.trim()) setTitle(file.name.replace(/\.(ppt|pptx)$/i, ''));
      onNotify('Presentation uploaded.', true);
    } catch (e) {
      onNotify(errorMessage(e), false);
    } finally {
      setPptUploading(false);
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
      if (!pptStoragePath && !mediaUrl.trim()) {
        onNotify('Upload a .ppt/.pptx file or enter a presentation URL.', false);
        return;
      }
      content = {
        storage_path: pptStoragePath || null,
        url: mediaUrl.trim() || null,
        embed_url: mediaUrl.trim() ? toOfficeEmbedUrl(mediaUrl.trim()) : null,
      };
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
          institution_id: course.institution_id,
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

  const startEditing = (act: EngagementActivity) => {
    setEditingId(act.id);
    setEditTitle(act.title);
    setEditUrl(String(act.content.url ?? ''));
    setEditPrompt(String(act.content.prompt ?? ''));
    setEditTimer(act.timer_seconds || 20);
  };

  const handleSaveEdit = async (act: EngagementActivity) => {
    if (!editTitle.trim()) {
      onNotify('Enter a title.', false);
      return;
    }
    const nextContent: Record<string, unknown> = { ...act.content };
    if (act.kind === 'ppt') {
      if (!editUrl.trim()) {
        onNotify('Enter a presentation URL.', false);
        return;
      }
      nextContent.url = editUrl.trim();
      nextContent.embed_url = toOfficeEmbedUrl(editUrl.trim());
    } else if (act.kind === 'youtube') {
      const vid = extractYoutubeId(editUrl.trim());
      if (!vid) {
        onNotify('Enter a valid YouTube URL.', false);
        return;
      }
      nextContent.url = editUrl.trim();
      nextContent.video_id = vid;
    } else if (act.kind === 'pdf') {
      nextContent.url = editUrl.trim() || null;
    } else if (act.kind === 'wordcloud') {
      if (!editPrompt.trim()) {
        onNotify('Enter a brainstorming prompt.', false);
        return;
      }
      nextContent.prompt = editPrompt.trim();
    }

    setSavingEdit(true);
    try {
      const { error: upErr } = await supabase
        .from('engagement_activities')
        .update({
          title: editTitle.trim(),
          timer_seconds: editTimer,
          content: nextContent,
          updated_at: new Date().toISOString(),
        })
        .eq('id', act.id);
      if (upErr) throw upErr;
      setEditingId(null);
      onNotify('Activity updated.', true);
      reload();
    } catch (e) {
      onNotify(errorMessage(e), false);
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteActivity = async (act: EngagementActivity) => {
    try {
      const { error: delErr } = await supabase
        .from('engagement_activities')
        .delete()
        .eq('id', act.id);
      if (delErr) throw delErr;
      if (selectedId === act.id) setSelectedId('');
      setEditingId(null);
      onNotify('Activity deleted.', true);
      reload();
    } catch (e) {
      onNotify(errorMessage(e), false);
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
      if (patch.status === 'completed' || patch.status === 'closed') {
        meet.stopMedia();
        setPresenterStageOpen(false);
        setShowCompletedPreview(false);
      }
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
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Kpis
        items={[
          { label: 'Total activities', value: list.length },
          { label: 'Live now', value: list.filter((a) => a.status === 'live').length },
          { label: 'Completed', value: list.filter((a) => a.status === 'completed').length },
        ]}
      />

      <Card title="Create engagement activity">
        <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--muted)' }}>
          Students entering a live engagement are locked in full-screen until you mark it completed or close it.
        </p>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
            gap: 12,
          }}
        >
          <div>
            <label className="field-label">Activity type</label>
            <select
              className="field"
              style={{ width: '100%' }}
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
            <label className="field-label">Activity title</label>
            <input
              className="field"
              style={{ width: '100%' }}
              placeholder="e.g. Stacks & Queues Rapid Quiz"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>
          {(kind === 'kahoot_quiz' || kind === 'wordcloud') && (
            <div>
              <label className="field-label">Timer (seconds)</label>
              <input
                type="number"
                min={10}
                max={600}
                className="field"
                style={{ width: '100%' }}
                value={timerSec}
                onChange={(e) => setTimerSec(Number(e.target.value) || 20)}
              />
            </div>
          )}
        </div>

        {kind === 'kahoot_quiz' && (
          <div style={subBoxStyle}>
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 10,
                alignItems: 'flex-end',
              }}
            >
              <div style={{ flex: '1 1 180px', minWidth: 0 }}>
                <label className="field-label">AI Topic</label>
                <input
                  className="field field-sm"
                  style={{ width: '100%' }}
                  placeholder="e.g. Binary Search Trees"
                  value={aiTopic}
                  onChange={(e) => setAiTopic(e.target.value)}
                />
              </div>
              <div style={{ flex: '0 1 120px' }}>
                <label className="field-label">Difficulty</label>
                <select
                  className="field field-sm"
                  style={{ width: '100%' }}
                  value={aiDiff}
                  onChange={(e) => setAiDiff(e.target.value as 'easy' | 'medium' | 'hard')}
                >
                  <option value="easy">Easy</option>
                  <option value="medium">Medium</option>
                  <option value="hard">Hard</option>
                </select>
              </div>
              <div style={{ flex: '0 1 84px' }}>
                <label className="field-label">Questions</label>
                <input
                  type="number"
                  min={1}
                  max={25}
                  className="field field-sm"
                  style={{ width: '100%' }}
                  value={aiCount}
                  onChange={(e) => setAiCount(Math.max(1, Math.min(25, Number(e.target.value) || 5)))}
                />
              </div>
              <button
                type="button"
                className="btn btn-teal field-sm"
                disabled={aiBusy}
                onClick={handleGenerateQuiz}
              >
                {aiBusy ? 'Generating…' : 'Assist: Generate Quiz'}
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {quizQuestions.map((q, idx) => (
                <div
                  key={idx}
                  style={{
                    padding: 12,
                    borderRadius: 8,
                    border: '1px solid var(--line)',
                    background: 'var(--surface)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span className="mono" style={{ fontSize: 12, fontWeight: 600 }}>
                      Question {idx + 1}
                    </span>
                    {quizQuestions.length > 1 && (
                      <button
                        type="button"
                        className="btn btn-ghost field-sm"
                        style={{ color: 'var(--bad)' }}
                        onClick={() => setQuizQuestions(quizQuestions.filter((_, i) => i !== idx))}
                      >
                        Remove
                      </button>
                    )}
                  </div>
                  <input
                    className="field field-sm"
                    placeholder="Question prompt"
                    value={q.prompt}
                    onChange={(e) => {
                      const next = [...quizQuestions];
                      next[idx] = { ...q, prompt: e.target.value };
                      setQuizQuestions(next);
                    }}
                  />
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8 }}>
                    {q.options.map((opt, oi) => (
                      <div key={oi} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <input
                          type="radio"
                          name={`correct-${idx}`}
                          checked={q.correct_index === oi}
                          onChange={() => {
                            const next = [...quizQuestions];
                            next[idx] = { ...q, correct_index: oi };
                            setQuizQuestions(next);
                          }}
                          title="Mark as correct option"
                        />
                        <input
                          className="field field-sm"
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
              <div>
                <button
                  type="button"
                  className="btn field-sm"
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
          </div>
        )}

        {kind === 'flashcards' && (
          <div style={subBoxStyle}>
            {cards.map((c, idx) => (
              <div
                key={idx}
                style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 8, alignItems: 'center' }}
              >
                <input
                  className="field field-sm"
                  placeholder="Front (term / question)"
                  value={c.front}
                  onChange={(e) => {
                    const next = [...cards];
                    next[idx] = { ...c, front: e.target.value };
                    setCards(next);
                  }}
                />
                <input
                  className="field field-sm"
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
                  className="btn btn-ghost field-sm"
                  onClick={() => setCards(cards.filter((_, i) => i !== idx))}
                >
                  Remove
                </button>
              </div>
            ))}
            <div>
              <button
                type="button"
                className="btn btn-ghost field-sm"
                onClick={() => setCards([...cards, { front: '', back: '' }])}
              >
                + Add Flashcard
              </button>
            </div>
          </div>
        )}

        {kind === 'match_columns' && (
          <div style={subBoxStyle}>
            {pairs.map((p, idx) => (
              <div
                key={idx}
                style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 8, alignItems: 'center' }}
              >
                <input
                  className="field field-sm"
                  placeholder="Column A item"
                  value={p.left}
                  onChange={(e) => {
                    const next = [...pairs];
                    next[idx] = { ...p, left: e.target.value };
                    setPairs(next);
                  }}
                />
                <input
                  className="field field-sm"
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
                  className="btn btn-ghost field-sm"
                  onClick={() => setPairs(pairs.filter((_, i) => i !== idx))}
                >
                  Remove
                </button>
              </div>
            ))}
            <div>
              <button
                type="button"
                className="btn btn-ghost field-sm"
                onClick={() => setPairs([...pairs, { left: '', right: '' }])}
              >
                + Add Pair
              </button>
            </div>
          </div>
        )}

        {kind === 'wordcloud' && (
          <div style={subBoxStyle}>
            <label className="field-label">Brainstorming Prompt</label>
            <textarea
              rows={2}
              className="field"
              placeholder="e.g. Name one real-world use case of Hash Tables in 1-3 words…"
              value={wcPrompt}
              onChange={(e) => setWcPrompt(e.target.value)}
            />
          </div>
        )}

        {kind === 'youtube' && (
          <div style={subBoxStyle}>
            <label className="field-label">YouTube Video URL</label>
            <input
              className="field"
              placeholder="https://www.youtube.com/watch?v=..."
              value={mediaUrl}
              onChange={(e) => setMediaUrl(e.target.value)}
            />
          </div>
        )}

        {kind === 'ppt' && (
          <div style={subBoxStyle}>
            <label className="field-label">Upload PPT / PPTX (or paste Google Slides / Drive / OneDrive URL)</label>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
              <input
                type="file"
                accept=".ppt,.pptx,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation"
                disabled={pptUploading}
                onChange={(e) => void handlePptUpload(e.target.files?.[0])}
              />
              {pptUploading && <span className="mono" style={{ fontSize: 12 }}>Uploading…</span>}
              {pptStoragePath && <Chip tone="good">Uploaded: {pptStoragePath.split('/').pop()}</Chip>}
            </div>
            <input
              className="field field-sm"
              placeholder="Optional Google Slides / Drive / OneDrive URL"
              value={mediaUrl}
              onChange={(e) => setMediaUrl(e.target.value)}
            />
          </div>
        )}

        {kind === 'pdf' && (
          <div style={subBoxStyle}>
            <label className="field-label">Upload PDF (or paste PDF URL)</label>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
              <input
                type="file"
                accept="application/pdf,.pdf"
                disabled={pdfUploading}
                onChange={(e) => void handlePdfUpload(e.target.files?.[0])}
              />
              {pdfUploading && <span className="mono" style={{ fontSize: 12 }}>Uploading…</span>}
              {pdfStoragePath && <Chip tone="good">Uploaded: {pdfStoragePath.split('/').pop()}</Chip>}
            </div>
            <input
              className="field field-sm"
              placeholder="Optional external PDF URL"
              value={mediaUrl}
              onChange={(e) => setMediaUrl(e.target.value)}
            />
          </div>
        )}

        <div style={{ marginTop: 14, display: 'flex', justifyContent: 'flex-end' }}>
          <button type="button" className="btn btn-primary" disabled={saving} onClick={handleCreate}>
            {saving ? 'Saving…' : 'Create Activity'}
          </button>
        </div>
      </Card>

      {list.length === 0 ? (
        <Empty title="No engagements yet" body="Create a live quiz, flashcards, brainstorm, or media activity above." />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <Card title="Activities">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {list.map((a) => {
                const selected = activeActivity?.id === a.id;
                return (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => setSelectedId(a.id)}
                    style={{
                      width: '100%',
                      padding: 12,
                      borderRadius: 8,
                      textAlign: 'left',
                      cursor: 'pointer',
                      border: selected ? '1.5px solid var(--accent)' : '1px solid var(--border)',
                      background: selected ? 'var(--surface-alt)' : 'var(--surface)',
                      color: 'var(--ink)',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <strong style={{ fontSize: 13 }}>{a.title}</strong>
                      <Chip tone={a.status === 'live' ? 'good' : a.status === 'completed' ? 'neutral' : 'warn'}>
                        {a.status}
                      </Chip>
                    </div>
                    <div className="mono" style={{ marginTop: 4, fontSize: 11, color: 'var(--muted)' }}>
                      {KIND_LABELS[a.kind]} · {formatDateTimeIst(a.created_at)}
                    </div>
                  </button>
                );
              })}
            </div>
          </Card>

          {activeActivity && (
            <Card
              title={activeActivity.title}
              actions={
                <Chip tone={activeActivity.status === 'live' ? 'good' : 'neutral'}>
                  {KIND_LABELS[activeActivity.kind]} · {activeActivity.status}
                </Chip>
              }
            >
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {activeActivity.status !== 'live' && (
                  <button
                    type="button"
                    className="btn btn-primary field-sm"
                    title="Launches live and locks student screens in fullscreen"
                    onClick={() => {
                      setPresenterStageOpen(true);
                      void updateActivityStatus(activeActivity, {
                        status: 'live',
                        current_question_index: 0,
                        question_started_at: new Date().toISOString(),
                      });
                    }}
                  >
                    Launch Live
                  </button>
                )}
                {activeActivity.status === 'live' && (
                  <button
                    type="button"
                    className="btn btn-primary field-sm"
                    onClick={() => setPresenterStageOpen(true)}
                  >
                    Open Presenter Stage
                  </button>
                )}
                {activeActivity.status === 'live' && activeActivity.kind === 'kahoot_quiz' && (
                  <button
                    type="button"
                    className="btn btn-teal field-sm"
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
                      className="btn btn-ghost field-sm"
                      title="Marks completed and unlocks student screens"
                      onClick={() => void updateActivityStatus(activeActivity, { status: 'completed' })}
                    >
                      Mark Completed
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost field-sm"
                      style={{ color: 'var(--bad)' }}
                      onClick={() => void updateActivityStatus(activeActivity, { status: 'closed' })}
                    >
                      Close Activity
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="btn field-sm"
                  onClick={() => (editingId === activeActivity.id ? setEditingId(null) : startEditing(activeActivity))}
                >
                  {editingId === activeActivity.id ? 'Cancel Edit' : 'Edit'}
                </button>
                {activeActivity.status !== 'live' && (
                  <button
                    type="button"
                    className="btn btn-ghost field-sm"
                    style={{ color: 'var(--bad)' }}
                    onClick={() => void handleDeleteActivity(activeActivity)}
                  >
                    Delete
                  </button>
                )}
              </div>

              {editingId === activeActivity.id && (
                <div style={subBoxStyle}>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
                    <div>
                      <label className="field-label">Title</label>
                      <input
                        className="field field-sm"
                        style={{ width: '100%' }}
                        value={editTitle}
                        onChange={(e) => setEditTitle(e.target.value)}
                      />
                    </div>
                    {(activeActivity.kind === 'kahoot_quiz' || activeActivity.kind === 'wordcloud') && (
                      <div>
                        <label className="field-label">Timer (seconds)</label>
                        <input
                          type="number"
                          min={10}
                          max={600}
                          className="field field-sm"
                          style={{ width: '100%' }}
                          value={editTimer}
                          onChange={(e) => setEditTimer(Number(e.target.value) || 20)}
                        />
                      </div>
                    )}
                  </div>
                  {(activeActivity.kind === 'ppt' ||
                    activeActivity.kind === 'youtube' ||
                    activeActivity.kind === 'pdf') && (
                    <div>
                      <label className="field-label">
                        {activeActivity.kind === 'youtube'
                          ? 'YouTube URL'
                          : activeActivity.kind === 'pdf'
                            ? 'External PDF URL'
                            : 'PowerPoint / Google Slides / Drive URL'}
                      </label>
                      <input
                        className="field field-sm"
                        style={{ width: '100%' }}
                        value={editUrl}
                        onChange={(e) => setEditUrl(e.target.value)}
                      />
                    </div>
                  )}
                  {activeActivity.kind === 'wordcloud' && (
                    <div>
                      <label className="field-label">Brainstorming Prompt</label>
                      <textarea
                        rows={2}
                        className="field field-sm"
                        style={{ width: '100%' }}
                        value={editPrompt}
                        onChange={(e) => setEditPrompt(e.target.value)}
                      />
                    </div>
                  )}
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <button
                      type="button"
                      className="btn btn-primary field-sm"
                      disabled={savingEdit}
                      onClick={() => void handleSaveEdit(activeActivity)}
                    >
                      {savingEdit ? 'Saving…' : 'Save Changes'}
                    </button>
                  </div>
                </div>
              )}

              {activeActivity.status === 'live' && (
                <div
                  style={{
                    marginTop: 14,
                    padding: 14,
                    borderRadius: 10,
                    border: '1px solid var(--border)',
                    background: 'var(--surface-alt)',
                    color: 'var(--ink)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <strong style={{ fontSize: 13 }}>Live Meet Presenter Mode</strong>
                      <Chip tone={meet.micOn || meet.camOn ? 'good' : 'neutral'}>
                        {meet.camOn ? 'Camera + Mic Live' : meet.micOn ? 'Mic Live' : 'Audio Off'}
                      </Chip>
                      <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                        {meet.peersCount} connected
                      </span>
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      <button
                        type="button"
                        className={`btn field-sm ${meet.micOn && !meet.camOn ? 'btn-teal' : ''}`}
                        onClick={() => void meet.startMedia(true, false)}
                      >
                        Speak (Mic Only)
                      </button>
                      <button
                        type="button"
                        className={`btn field-sm ${meet.camOn ? 'btn-teal' : ''}`}
                        onClick={() => void meet.startMedia(true, true)}
                      >
                        Camera + Mic
                      </button>
                      <button
                        type="button"
                        className={`btn field-sm ${meet.screenSharing ? 'btn-teal' : ''}`}
                        onClick={() => void meet.startScreenShare()}
                      >
                        {meet.screenSharing ? 'Sharing Screen' : 'Share Screen'}
                      </button>
                      {(meet.micOn || meet.camOn || meet.screenSharing) && (
                        <button
                          type="button"
                          className="btn field-sm"
                          style={{ color: 'var(--bad)' }}
                          onClick={() => meet.stopMedia()}
                        >
                          Mute / Stop
                        </button>
                      )}
                    </div>
                  </div>

                  {meet.mediaError && (
                    <div
                      role="alert"
                      style={{
                        padding: '8px 10px',
                        borderRadius: 10,
                        background: 'rgba(153, 27, 27, 0.28)',
                        border: '1px solid rgba(248, 113, 113, 0.45)',
                        color: '#FECACA',
                        fontSize: 12,
                        lineHeight: 1.4,
                      }}
                    >
                      {meet.mediaError}
                    </div>
                  )}

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
                    <input
                      className="field field-sm"
                      style={{ flex: '1 1 240px' }}
                      placeholder="Live presenter cue / slide note (shows on student screens)…"
                      value={meet.presenterNote}
                      onChange={(e) => meet.setPresenterNote(e.target.value)}
                    />
                    {meet.camOn && (
                      <video
                        ref={localVideoRef}
                        muted
                        autoPlay
                        playsInline
                        style={{ width: 120, height: 80, borderRadius: 8, objectFit: 'cover', background: '#000' }}
                      />
                    )}
                  </div>

                  {meet.raisedHands.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                        Raised hands ({meet.raisedHands.length}) — Allow mic to let a student speak:
                      </span>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                        {meet.raisedHands.map((h) => {
                          const isAllowed = meet.allowedSpeakers.has(h.studentId);
                          return (
                            <div
                              key={h.studentId}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 6,
                                padding: '4px 8px',
                                borderRadius: 8,
                                border: '1px solid var(--border)',
                                background: 'var(--surface)',
                                color: 'var(--ink)',
                              }}
                            >
                              <span style={{ fontSize: 12, fontWeight: 500 }}>✋ {h.name}</span>
                              {isAllowed ? (
                                <button
                                  type="button"
                                  className="btn field-sm"
                                  style={{ color: 'var(--bad)' }}
                                  onClick={() => void meet.revokeStudentMic(h.studentId)}
                                >
                                  Revoke Mic
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  className="btn btn-teal field-sm"
                                  onClick={() => void meet.allowStudentToSpeak(h.studentId)}
                                >
                                  Allow to Speak
                                </button>
                              )}
                              <button
                                type="button"
                                className="btn btn-ghost field-sm"
                                onClick={() => meet.clearHand(h.studentId)}
                                title="Dismiss hand"
                              >
                                ×
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {activeActivity.kind === 'kahoot_quiz' && (() => {
                const qs = (activeActivity.content.questions as KahootQuestionItem[] | undefined) ?? [];
                const curQ = qs[activeActivity.current_question_index];
                const curResponses = responses.filter(
                  (r) => r.question_index === activeActivity.current_question_index,
                );
                const tileColors = ['#E21B3C', '#1368CE', '#D89E00', '#26890C'];
                const tileShapes = ['▲', '◆', '●', '■'];
                const counts = (curQ?.options ?? []).map(
                  (_, oi) =>
                    curResponses.filter(
                      (r) => (r.answer_json as { selected_index?: number })?.selected_index === oi,
                    ).length,
                );
                const maxCount = Math.max(1, ...counts);

                return (
                  <div style={{ marginTop: 16, display: 'flex', flexDirection: 'column', gap: 16 }}>
                    {curQ && (
                      <div
                        style={{
                          padding: 14,
                          borderRadius: 10,
                          border: '1px solid var(--border)',
                          background: 'var(--surface-alt)',
                          color: 'var(--ink)',
                        }}
                      >
                        <div className="mono" style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 6 }}>
                          Q{activeActivity.current_question_index + 1}: {curQ.prompt} ({curResponses.length} responses)
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 10, alignItems: 'end', height: 96, paddingTop: 10 }}>
                          {curQ.options.slice(0, 4).map((_, oi) => {
                            const cnt = counts[oi] ?? 0;
                            const h = Math.max(12, Math.round((cnt / maxCount) * 68));
                            return (
                              <div key={oi} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
                                <span className="mono" style={{ fontSize: 11, fontWeight: 700 }}>{cnt}</span>
                                <div
                                  style={{
                                    width: '100%',
                                    height: h,
                                    borderRadius: '6px 6px 2px 2px',
                                    background: tileColors[oi],
                                    color: '#fff',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    fontSize: 12,
                                  }}
                                >
                                  {tileShapes[oi]}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    <div>
                      <div className="mono" style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 8 }}>
                        LIVE LEADERBOARD ({leaderboard.length} PARTICIPANTS)
                      </div>
                      {leaderboard.length === 0 ? (
                        <div style={{ fontSize: 13, color: 'var(--muted)' }}>Waiting for student responses…</div>
                      ) : (
                        <table>
                          <thead>
                            <tr>
                              <th>Rank</th>
                              <th>Student</th>
                              <th style={{ textAlign: 'right' }}>Points</th>
                              <th style={{ textAlign: 'right' }}>Correct</th>
                            </tr>
                          </thead>
                          <tbody>
                            {leaderboard.map((row, idx) => (
                              <tr key={row.student_id}>
                                <td className="mono">#{idx + 1}</td>
                                <td>
                                  {row.full_name} {row.roll_no ? `(${row.roll_no})` : ''}
                                </td>
                                <td className="mono" style={{ textAlign: 'right' }}>{row.total_points}</td>
                                <td className="mono" style={{ textAlign: 'right' }}>{row.correct_count}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </div>
                  </div>
                );
              })()}

              {activeActivity.kind === 'wordcloud' && (
                <div style={{ marginTop: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div style={subBoxStyle}>
                    <strong style={{ fontSize: 13 }}>Prompt: {String(activeActivity.content.prompt ?? '')}</strong>
                  </div>
                  <div>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 8 }}>
                      WORD CLOUD ({wordCounts.length} TERMS · {responses.length} SNAPSHOTS)
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: 8,
                        padding: 14,
                        borderRadius: 8,
                        border: '1px solid var(--line)',
                      }}
                    >
                      {wordCounts.length === 0 ? (
                        <span style={{ fontSize: 13, color: 'var(--muted)' }}>
                          No brainstorming snapshots submitted yet.
                        </span>
                      ) : (
                        wordCounts.map(([word, count]) => (
                          <Chip key={word} tone="good">
                            <span style={{ fontSize: `${Math.min(20, 12 + count * 2)}px` }}>
                              {word} ({count})
                            </span>
                          </Chip>
                        ))
                      )}
                    </div>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8 }}>
                    {responses.map((r) => {
                      const prof = profileMap.get(r.student_id);
                      return (
                        <div
                          key={r.id}
                          style={{ padding: 10, borderRadius: 8, border: '1px solid var(--line)', fontSize: 13 }}
                        >
                          <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                            {prof?.full_name ?? 'Student'} {prof?.roll_no ? `(${prof.roll_no})` : ''}
                          </div>
                          <div style={{ marginTop: 4 }}>{String((r.answer_json as { text?: string })?.text ?? '')}</div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {(activeActivity.kind === 'ppt' ||
                activeActivity.kind === 'pdf' ||
                activeActivity.kind === 'youtube') &&
                (activeActivity.status === 'completed' || activeActivity.status === 'closed') && (
                  <div style={{ marginTop: 12 }}>
                    <button
                      type="button"
                      className="btn field-sm"
                      onClick={() => setShowCompletedPreview((v) => !v)}
                    >
                      {showCompletedPreview ? 'Hide Slides / Media Preview' : 'Show Slides / Media Preview'}
                    </button>
                  </div>
                )}

              {activeActivity.kind === 'ppt' &&
                ((activeActivity.status !== 'completed' && activeActivity.status !== 'closed') ||
                  showCompletedPreview) && (
                <div style={{ marginTop: 14 }}>
                  {facultyPptUrl ? (
                    <iframe
                      title={activeActivity.title}
                      style={{ width: '100%', height: 420, borderRadius: 8, border: '1px solid var(--line)', background: '#fff' }}
                      src={facultyPptUrl}
                      allowFullScreen
                    />
                  ) : (
                    <div style={{ padding: 24, textAlign: 'center', color: 'var(--muted)' }}>Loading presentation…</div>
                  )}
                </div>
              )}

              {activeActivity.kind === 'pdf' &&
                ((activeActivity.status !== 'completed' && activeActivity.status !== 'closed') ||
                  showCompletedPreview) && (
                <div style={{ marginTop: 14 }}>
                  {facultyPdfUrl ? (
                    <iframe
                      title={activeActivity.title}
                      style={{ width: '100%', height: 420, borderRadius: 8, border: '1px solid var(--line)', background: '#fff' }}
                      src={facultyPdfUrl}
                    />
                  ) : (
                    <div style={{ padding: 24, textAlign: 'center', color: 'var(--muted)' }}>Loading PDF preview…</div>
                  )}
                </div>
              )}

              {activeActivity.kind === 'youtube' &&
                ((activeActivity.status !== 'completed' && activeActivity.status !== 'closed') ||
                  showCompletedPreview) && (
                <div style={{ marginTop: 14 }}>
                  <iframe
                    title={activeActivity.title}
                    style={{ width: '100%', aspectRatio: '16 / 9', borderRadius: 8, border: '1px solid var(--line)' }}
                    src={`https://www.youtube.com/embed/${String(activeActivity.content.video_id ?? '')}`}
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                    allowFullScreen
                  />
                </div>
              )}

              {(activeActivity.kind === 'flashcards' ||
                activeActivity.kind === 'match_columns' ||
                activeActivity.kind === 'youtube' ||
                activeActivity.kind === 'ppt' ||
                activeActivity.kind === 'pdf') && (
                <div style={{ marginTop: 14, fontSize: 13, color: 'var(--muted)' }}>
                  Responses / completions recorded: <strong>{responses.filter((r) => r.question_index >= 0).length}</strong>
                </div>
              )}

              <div style={{ marginTop: 18 }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                    ENGAGEMENT ATTENDANCE REPORT
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span className="mono" style={{ fontSize: 11 }}>
                      Present: <strong>{attendanceSummary.presentCount}</strong> · Absent: <strong>{attendanceSummary.absentCount}</strong>
                    </span>
                    {attendanceSummary.rows.length > 0 && (
                      <button
                        type="button"
                        className="btn field-sm"
                        onClick={() =>
                          downloadCsv(
                            `${course.code}-${activeActivity.title.replace(/[^a-zA-Z0-9_-]+/g, '_')}-attendance.csv`,
                            ['Roll No', 'Student Name', 'Status', 'Joined At', 'Left Early At'],
                            attendanceSummary.rows.map((r) => [
                              r.roll || '—',
                              r.name,
                              r.status,
                              r.joinedAt ? formatDateTimeIst(r.joinedAt) : '—',
                              r.leftAt ? formatDateTimeIst(r.leftAt) : '—',
                            ]),
                          )
                        }
                      >
                        Download Attendance CSV
                      </button>
                    )}
                  </div>
                </div>
                {attendanceSummary.rows.length === 0 ? (
                  <div style={{ fontSize: 13, color: 'var(--muted)' }}>No students enrolled yet.</div>
                ) : (
                  <table>
                    <thead>
                      <tr>
                        <th>Roll No</th>
                        <th>Student</th>
                        <th>Status</th>
                        <th>Joined</th>
                      </tr>
                    </thead>
                    <tbody>
                      {attendanceSummary.rows.map((row) => (
                        <tr key={row.id}>
                          <td className="mono">{row.roll || '—'}</td>
                          <td>{row.name}</td>
                          <td>
                            <Chip
                              tone={
                                row.status === 'Present'
                                  ? 'good'
                                  : row.status === 'Not joined'
                                    ? 'neutral'
                                    : 'bad'
                              }
                            >
                              {row.status}
                            </Chip>
                          </td>
                          <td className="mono" style={{ fontSize: 11 }}>
                            {row.joinedAt ? formatDateTimeIst(row.joinedAt) : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </Card>
          )}
        </div>
      )}

      {presenterStageOpen && activeActivity && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9000,
            background:
              'radial-gradient(at 15% 10%, rgba(14, 94, 82, 0.22) 0px, transparent 50%), radial-gradient(at 85% 90%, rgba(37, 99, 235, 0.16) 0px, transparent 55%), #090D16',
            color: '#F8FAFC',
            display: 'flex',
            flexDirection: 'column',
            padding: '12px 18px 16px',
            gap: 12,
            height: '100vh',
            overflow: 'hidden',
          }}
        >
          {/* 3-Zone Studio Top Header */}
          <header
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 12,
              padding: '10px 14px',
              borderRadius: 16,
              background: 'rgba(15, 23, 42, 0.78)',
              border: '1px solid rgba(255,255,255,0.12)',
              backdropFilter: 'blur(20px)',
              WebkitBackdropFilter: 'blur(20px)',
              flexShrink: 0,
            }}
          >
            {/* Zone 1: Status + Title + Live Telemetry */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
              <span
                className="mono"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '4px 10px',
                  borderRadius: 999,
                  fontSize: 11,
                  fontWeight: 600,
                  background: activeActivity.status === 'live' ? 'rgba(16, 185, 129, 0.18)' : 'rgba(255,255,255,0.08)',
                  border: activeActivity.status === 'live' ? '1px solid rgba(52, 211, 153, 0.45)' : '1px solid rgba(255,255,255,0.16)',
                  color: activeActivity.status === 'live' ? '#34D399' : '#CBD5E1',
                }}
              >
                <span
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: 999,
                    background: activeActivity.status === 'live' ? '#34D399' : '#94A3B8',
                  }}
                />
                {activeActivity.status === 'live' ? 'LIVE PRESENTER' : activeActivity.status.toUpperCase()}
              </span>
              <strong
                style={{
                  fontSize: 15,
                  fontWeight: 600,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  maxWidth: 280,
                }}
              >
                {activeActivity.title}
              </strong>
              <span
                className="mono"
                style={{
                  fontSize: 11,
                  padding: '3px 9px',
                  borderRadius: 999,
                  background: 'rgba(255,255,255,0.06)',
                  border: '1px solid rgba(255,255,255,0.1)',
                  color: '#CBD5E1',
                }}
              >
                {meet.peersCount} connected · {attendanceSummary.presentCount} present
              </span>
              {meet.raisedHands.length > 0 && (
                <button
                  type="button"
                  onClick={() => setStageTab('people')}
                  style={{
                    ...stageBtn(false, 'default'),
                    height: 26,
                    padding: '0 10px',
                    background: 'rgba(245, 158, 11, 0.2)',
                    borderColor: 'rgba(251, 191, 36, 0.45)',
                    color: '#FDE68A',
                  }}
                >
                  {meet.raisedHands.length} Raised Hand{meet.raisedHands.length > 1 ? 's' : ''}
                </button>
              )}
            </div>

            {/* Zone 2: AV & Broadcast Media Controls */}
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: 6,
                padding: 4,
                borderRadius: 999,
                background: 'rgba(255,255,255,0.05)',
                border: '1px solid rgba(255,255,255,0.1)',
              }}
            >
              <button
                type="button"
                style={stageBtn(meet.micOn && !meet.camOn, meet.micOn && !meet.camOn ? 'teal' : 'default')}
                onClick={() => void meet.startMedia(true, false)}
              >
                {meet.micOn && !meet.camOn ? 'Mic Live' : 'Mic Only'}
              </button>
              <button
                type="button"
                style={stageBtn(meet.camOn, meet.camOn ? 'teal' : 'default')}
                onClick={() => void meet.startMedia(true, true)}
              >
                {meet.camOn ? 'Camera + Mic Live' : 'Camera + Mic'}
              </button>
              <button
                type="button"
                style={stageBtn(meet.screenSharing, meet.screenSharing ? 'teal' : 'default')}
                onClick={() => void meet.startScreenShare()}
              >
                {meet.screenSharing ? 'Sharing Screen' : 'Share Screen'}
              </button>
              {(meet.micOn || meet.camOn || meet.screenSharing) && (
                <button
                  type="button"
                  style={stageBtn(false, 'danger')}
                  onClick={() => meet.stopMedia()}
                >
                  Stop Media
                </button>
              )}
            </div>

            {/* Zone 3: Session Lifecycle */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {activeActivity.status === 'live' && (
                <>
                  <button
                    type="button"
                    style={stageBtn(true, 'primary')}
                    onClick={() => {
                      setPresenterStageOpen(false);
                      void updateActivityStatus(activeActivity, { status: 'completed' });
                    }}
                  >
                    Mark Completed
                  </button>
                  <button
                    type="button"
                    style={stageBtn(false, 'danger')}
                    onClick={() => {
                      setPresenterStageOpen(false);
                      void updateActivityStatus(activeActivity, { status: 'closed' });
                    }}
                  >
                    Close Activity
                  </button>
                </>
              )}
              <button
                type="button"
                style={stageBtn(false, 'ghost')}
                onClick={() => setPresenterStageOpen(false)}
              >
                Minimize
              </button>
            </div>
          </header>

          {/* Studio Body: Main Teaching Canvas + Organized Tabbed Inspector */}
          <div
            style={{
              flex: 1,
              display: 'grid',
              gridTemplateColumns: 'minmax(0, 1fr) 320px',
              gap: 14,
              minHeight: 0,
            }}
          >
            {/* Left Column: Stage Viewport + Bottom Floating Teaching Bar */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0, minHeight: 0 }}>
              <div
                style={{
                  position: 'relative',
                  flex: 1,
                  minHeight: 0,
                  borderRadius: 16,
                  overflow: 'hidden',
                  border: '1px solid rgba(255,255,255,0.14)',
                  background: whiteboardOpen ? '#FFFFFF' : '#020617',
                  boxShadow: '0 20px 50px rgba(0,0,0,0.45)',
                  display: 'flex',
                  flexDirection: 'column',
                }}
              >
                <canvas
                  ref={drawCanvasRef}
                  width={960}
                  height={540}
                  style={{
                    position: 'absolute',
                    inset: 0,
                    width: '100%',
                    height: '100%',
                    zIndex: 20,
                    pointerEvents: drawTool === 'none' && !whiteboardOpen ? 'none' : 'auto',
                    cursor:
                      drawTool === 'laser'
                        ? 'crosshair'
                        : drawTool !== 'none' || whiteboardOpen
                          ? 'cell'
                          : 'default',
                  }}
                  onPointerDown={(e) => {
                    const effectiveTool = drawTool === 'none' && whiteboardOpen ? 'pen' : drawTool;
                    if (effectiveTool === 'none' || effectiveTool === 'laser') return;
                    const rect = e.currentTarget.getBoundingClientRect();
                    const x = (e.clientX - rect.left) / rect.width;
                    const y = (e.clientY - rect.top) / rect.height;
                    isDrawingRef.current = true;
                    activePointsRef.current = [{ x, y }];
                  }}
                  onPointerMove={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    const nx = (e.clientX - rect.left) / rect.width;
                    const ny = (e.clientY - rect.top) / rect.height;
                    if (drawTool === 'laser') {
                      meet.sendLaser({ x: nx, y: ny });
                      return;
                    }
                    if (!isDrawingRef.current) return;
                    const effectiveTool = drawTool === 'none' && whiteboardOpen ? 'pen' : drawTool;
                    const ctx = e.currentTarget.getContext('2d');
                    const pts = activePointsRef.current;
                    const prev = pts[pts.length - 1];
                    pts.push({ x: nx, y: ny });
                    if (ctx && prev) {
                      ctx.save();
                      ctx.globalCompositeOperation = effectiveTool === 'eraser' ? 'destination-out' : 'source-over';
                      ctx.strokeStyle = effectiveTool === 'eraser' ? '#000000' : drawColor;
                      ctx.lineWidth = effectiveTool === 'eraser' ? 22 : effectiveTool === 'highlighter' ? 14 : 3;
                      ctx.globalAlpha = effectiveTool === 'highlighter' ? 0.35 : 1;
                      ctx.lineCap = 'round';
                      ctx.lineJoin = 'round';
                      ctx.beginPath();
                      ctx.moveTo(prev.x * e.currentTarget.width, prev.y * e.currentTarget.height);
                      ctx.lineTo(nx * e.currentTarget.width, ny * e.currentTarget.height);
                      ctx.stroke();
                      ctx.restore();
                    }
                  }}
                  onPointerUp={() => {
                    if (!isDrawingRef.current) return;
                    isDrawingRef.current = false;
                    const effectiveTool = drawTool === 'none' && whiteboardOpen ? 'pen' : drawTool;
                    if (activePointsRef.current.length > 1) {
                      const stroke: AnnotationStroke =
                        effectiveTool === 'eraser'
                          ? {
                              color: '#000000',
                              width: 22,
                              points: activePointsRef.current,
                              composite: 'destination-out',
                            }
                          : {
                              color: effectiveTool === 'highlighter' ? `${drawColor}59` : drawColor,
                              width: effectiveTool === 'highlighter' ? 14 : 3,
                              points: activePointsRef.current,
                              composite: 'source-over',
                            };
                      setStrokesHistory((prev) => [...prev, stroke]);
                      setRedoStack([]);
                      meet.sendAnnotationStroke(stroke);
                    }
                    activePointsRef.current = [];
                  }}
                  onPointerLeave={() => {
                    if (drawTool === 'laser') meet.sendLaser(null);
                    isDrawingRef.current = false;
                  }}
                />

                {whiteboardOpen && (
                  <div
                    className="mono"
                    style={{
                      position: 'absolute',
                      top: 12,
                      left: 12,
                      zIndex: 25,
                      padding: '4px 10px',
                      borderRadius: 999,
                      background: 'rgba(15, 23, 42, 0.82)',
                      color: '#FFFFFF',
                      fontSize: 11,
                      pointerEvents: 'none',
                    }}
                  >
                    Whiteboard Mode — Annotations broadcast live to students
                  </div>
                )}

                {activeActivity.kind === 'ppt' && !whiteboardOpen && (
                  facultyPptUrl ? (
                    <iframe
                      title={activeActivity.title}
                      style={{ width: '100%', flex: 1, border: 'none', background: '#fff' }}
                      src={facultyPptUrl}
                      allowFullScreen
                    />
                  ) : (
                    <div style={{ padding: 40, textAlign: 'center', color: '#94A3B8' }}>Loading presentation…</div>
                  )
                )}
                {activeActivity.kind === 'pdf' && !whiteboardOpen && (
                  facultyPdfUrl ? (
                    <iframe
                      key={`${activeActivity.id}-pdf-p${meet.slideIndex + 1}`}
                      title={activeActivity.title}
                      style={{ width: '100%', flex: 1, border: 'none', background: '#fff' }}
                      src={`${facultyPdfUrl.split('#')[0]}#page=${meet.slideIndex + 1}`}
                    />
                  ) : (
                    <div style={{ padding: 40, textAlign: 'center', color: '#94A3B8' }}>Loading PDF…</div>
                  )
                )}
                {activeActivity.kind === 'youtube' && !whiteboardOpen && (
                  <iframe
                    title={activeActivity.title}
                    style={{ width: '100%', flex: 1, border: 'none' }}
                    src={`https://www.youtube.com/embed/${String(activeActivity.content.video_id ?? '')}`}
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                    allowFullScreen
                  />
                )}
                {activeActivity.kind !== 'ppt' && activeActivity.kind !== 'pdf' && activeActivity.kind !== 'youtube' && !whiteboardOpen && (
                  <div style={{ padding: 28, display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div className="mono" style={{ fontSize: 12, color: '#94A3B8' }}>
                      {KIND_LABELS[activeActivity.kind]} · {responses.length} responses recorded
                    </div>
                    <div style={{ fontSize: 18, fontWeight: 600 }}>{activeActivity.title}</div>
                    <div style={{ fontSize: 13, color: '#CBD5E1', maxWidth: 520 }}>
                      Switch to Whiteboard or use Quick Check and People tabs on the right to engage your class live.
                    </div>
                  </div>
                )}
              </div>

              {/* Bottom Floating Teaching & Annotation Dock */}
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 10,
                  padding: '8px 12px',
                  borderRadius: 14,
                  background: 'rgba(15, 23, 42, 0.82)',
                  border: '1px solid rgba(255,255,255,0.12)',
                  flexShrink: 0,
                }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                  <button
                    type="button"
                    style={stageBtn(drawTool === 'none' && !whiteboardOpen, drawTool === 'none' && !whiteboardOpen ? 'primary' : 'default')}
                    onClick={() => {
                      setDrawTool('none');
                      setWhiteboardOpen(false);
                      meet.sendLaser(null);
                    }}
                  >
                    Pointer (Interact)
                  </button>
                  <button
                    type="button"
                    style={stageBtn(drawTool === 'pen', drawTool === 'pen' ? 'primary' : 'default')}
                    onClick={() => setDrawTool((t) => (t === 'pen' ? 'none' : 'pen'))}
                  >
                    Pen
                  </button>
                  <button
                    type="button"
                    style={stageBtn(drawTool === 'highlighter', drawTool === 'highlighter' ? 'primary' : 'default')}
                    onClick={() => setDrawTool((t) => (t === 'highlighter' ? 'none' : 'highlighter'))}
                  >
                    Highlighter
                  </button>
                  <button
                    type="button"
                    style={stageBtn(drawTool === 'eraser', drawTool === 'eraser' ? 'primary' : 'default')}
                    onClick={() => setDrawTool((t) => (t === 'eraser' ? 'none' : 'eraser'))}
                  >
                    Eraser
                  </button>
                  <button
                    type="button"
                    style={stageBtn(drawTool === 'laser', drawTool === 'laser' ? 'primary' : 'default')}
                    onClick={() => {
                      const next = drawTool === 'laser' ? 'none' : 'laser';
                      setDrawTool(next);
                      if (next === 'none') meet.sendLaser(null);
                    }}
                  >
                    Laser
                  </button>

                  {(drawTool === 'pen' || drawTool === 'highlighter' || whiteboardOpen) && (
                    <div
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '0 8px',
                        height: 32,
                        borderRadius: 999,
                        background: 'rgba(255,255,255,0.06)',
                        border: '1px solid rgba(255,255,255,0.12)',
                      }}
                    >
                      {['#EF4444', '#3B82F6', '#10B981', '#F59E0B', '#141413'].map((c) => (
                        <button
                          key={c}
                          type="button"
                          aria-label={`Ink color ${c}`}
                          onClick={() => setDrawColor(c)}
                          style={{
                            width: 16,
                            height: 16,
                            borderRadius: 999,
                            background: c,
                            border: drawColor === c ? '2px solid #FFFFFF' : '1px solid rgba(255,255,255,0.35)',
                            cursor: 'pointer',
                            padding: 0,
                          }}
                        />
                      ))}
                    </div>
                  )}

                  <span style={{ width: 1, height: 20, background: 'rgba(255,255,255,0.14)', margin: '0 2px' }} />

                  <button
                    type="button"
                    disabled={strokesHistory.length === 0}
                    style={{
                      ...stageBtn(false, 'default'),
                      opacity: strokesHistory.length === 0 ? 0.4 : 1,
                      cursor: strokesHistory.length === 0 ? 'not-allowed' : 'pointer',
                    }}
                    onClick={handleUndo}
                    title="Undo last stroke or erase"
                  >
                    Undo
                  </button>
                  <button
                    type="button"
                    disabled={redoStack.length === 0}
                    style={{
                      ...stageBtn(false, 'default'),
                      opacity: redoStack.length === 0 ? 0.4 : 1,
                      cursor: redoStack.length === 0 ? 'not-allowed' : 'pointer',
                    }}
                    onClick={handleRedo}
                    title="Redo stroke or erase"
                  >
                    Redo
                  </button>
                  {strokesHistory.length > 0 && (
                    <button
                      type="button"
                      style={stageBtn(false, 'default')}
                      onClick={handleClearInk}
                    >
                      Clear Ink
                    </button>
                  )}

                  <span style={{ width: 1, height: 20, background: 'rgba(255,255,255,0.14)', margin: '0 2px' }} />

                  <button
                    type="button"
                    style={stageBtn(whiteboardOpen, whiteboardOpen ? 'teal' : 'default')}
                    onClick={() => {
                      setWhiteboardOpen((w) => {
                        const next = !w;
                        if (next && drawTool === 'none') setDrawTool('pen');
                        if (!next) setDrawTool('none');
                        return next;
                      });
                    }}
                  >
                    {whiteboardOpen ? 'Back to Slides' : 'Whiteboard'}
                  </button>

                  {activeActivity.kind === 'pdf' && !whiteboardOpen && (
                    <>
                      <span style={{ width: 1, height: 20, background: 'rgba(255,255,255,0.14)', margin: '0 2px' }} />
                      <button
                        type="button"
                        style={stageBtn(false, 'default')}
                        disabled={meet.slideIndex <= 0}
                        onClick={() => meet.setSlideIndex((p) => Math.max(0, p - 1))}
                      >
                        Prev Page
                      </button>
                      <span className="mono" style={{ fontSize: 11, color: '#CBD5E1', padding: '0 4px' }}>
                        Page {meet.slideIndex + 1}
                      </span>
                      <button
                        type="button"
                        style={stageBtn(false, 'teal')}
                        onClick={() => meet.setSlideIndex((p) => p + 1)}
                      >
                        Next Page
                      </button>
                    </>
                  )}
                </div>

                <span className="mono" style={{ fontSize: 11, color: '#94A3B8' }}>
                  {whiteboardOpen
                    ? 'Whiteboard active'
                    : drawTool === 'none'
                      ? 'Pointer active — click slides directly'
                      : `${drawTool.toUpperCase()} active — switch to Pointer to advance slides`}
                </span>
              </div>
            </div>

            {/* Right Column: Organized 3-Tab Studio Inspector */}
            <aside
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
                background: 'rgba(15, 23, 42, 0.78)',
                borderRadius: 16,
                padding: 12,
                border: '1px solid rgba(255,255,255,0.12)',
                minHeight: 0,
                overflowY: 'auto',
              }}
            >
              {/* Segmented Tab Switcher */}
              <div
                role="tablist"
                aria-label="Presenter tools"
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(3, 1fr)',
                  gap: 4,
                  padding: 4,
                  borderRadius: 12,
                  background: 'rgba(255,255,255,0.06)',
                  border: '1px solid rgba(255,255,255,0.1)',
                  flexShrink: 0,
                }}
              >
                {(
                  [
                    { id: 'controls', label: 'Tools' },
                    {
                      id: 'people',
                      label:
                        meet.raisedHands.length > 0
                          ? `People (${meet.raisedHands.length})`
                          : `People (${meet.peersCount})`,
                    },
                    { id: 'attendance', label: `Roll (${attendanceSummary.presentCount})` },
                  ] as const
                ).map((t) => {
                  const active = stageTab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setStageTab(t.id)}
                      style={{
                        height: 30,
                        borderRadius: 8,
                        border: 'none',
                        cursor: 'pointer',
                        fontSize: 11.5,
                        fontWeight: 600,
                        background: active ? 'rgba(255,255,255,0.16)' : 'transparent',
                        color: active ? '#FFFFFF' : '#94A3B8',
                      }}
                    >
                      {t.label}
                    </button>
                  );
                })}
              </div>

              {stageTab === 'controls' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {meet.mediaError && (
                    <div
                      role="alert"
                      style={{
                        padding: '8px 10px',
                        borderRadius: 10,
                        background: 'rgba(153, 27, 27, 0.28)',
                        border: '1px solid rgba(248, 113, 113, 0.45)',
                        color: '#FECACA',
                        fontSize: 12,
                        lineHeight: 1.4,
                      }}
                    >
                      {meet.mediaError}
                    </div>
                  )}

                  {meet.camOn && (
                    <video
                      ref={stageVideoRef}
                      muted
                      autoPlay
                      playsInline
                      style={{
                        width: '100%',
                        height: 156,
                        borderRadius: 12,
                        objectFit: 'cover',
                        background: '#000',
                        border: '1px solid rgba(255,255,255,0.14)',
                      }}
                    />
                  )}

                  {activeActivity.kind === 'ppt' && !meet.screenSharing && (
                    <div
                      style={{
                        ...stageCardStyle,
                        background: 'rgba(56, 189, 248, 0.1)',
                        borderColor: 'rgba(56, 189, 248, 0.3)',
                      }}
                    >
                      <div style={{ fontSize: 12, lineHeight: 1.45, color: '#E0F2FE' }}>
                        Students are locked in view-only mode. Share your screen so every slide transition appears live.
                      </div>
                      <button
                        type="button"
                        style={stageBtn(false, 'teal')}
                        onClick={() => void meet.startScreenShare()}
                      >
                        Share Slides Live
                      </button>
                    </div>
                  )}

                  {/* Live Cue / Slide Note */}
                  <div style={stageCardStyle}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <label className="mono" style={{ fontSize: 11, color: '#CBD5E1' }}>
                        LIVE CUE / SLIDE NOTE
                      </label>
                      {meet.presenterNote && (
                        <button
                          type="button"
                          onClick={() => meet.setPresenterNote('')}
                          style={{
                            background: 'none',
                            border: 'none',
                            color: '#94A3B8',
                            fontSize: 11,
                            cursor: 'pointer',
                          }}
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    <textarea
                      rows={3}
                      className="presenter-stage-input"
                      style={{ ...stageInputStyle, resize: 'vertical', minHeight: 74 }}
                      placeholder="Type a key takeaway or slide note for students…"
                      value={meet.presenterNote}
                      onChange={(e) => meet.setPresenterNote(e.target.value)}
                    />
                  </div>

                  {/* Quick Comprehension Check */}
                  <div style={stageCardStyle}>
                    <span className="mono" style={{ fontSize: 11, color: '#CBD5E1' }}>
                      QUICK COMPREHENSION CHECK
                    </span>
                    <input
                      className="presenter-stage-input"
                      style={stageInputStyle}
                      value={pollPrompt}
                      onChange={(e) => setPollPrompt(e.target.value)}
                      placeholder="Ask the class…"
                    />
                    {!meet.quickPoll ? (
                      <button
                        type="button"
                        style={stageBtn(false, 'teal')}
                        onClick={() => meet.launchQuickPoll(pollPrompt.trim() || 'Did you understand this?')}
                      >
                        Send Quick Check
                      </button>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                          <span style={{ color: '#34D399' }}>Got it: {meet.pollVotes.yes}</span>
                          <span style={{ color: '#FBBF24' }}>Explain: {meet.pollVotes.confused}</span>
                        </div>
                        <button
                          type="button"
                          style={stageBtn(false, 'default')}
                          onClick={() => meet.closeQuickPoll()}
                        >
                          Close Poll
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Quick Class Discussion Timer */}
                  <div style={stageCardStyle}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span className="mono" style={{ fontSize: 11, color: '#CBD5E1' }}>
                        CLASS TIMER
                      </span>
                      {classTimerLeft !== null && (
                        <span
                          className="mono"
                          style={{
                            fontSize: 13,
                            fontWeight: 700,
                            color: classTimerLeft === 0 ? '#F87171' : '#34D399',
                          }}
                        >
                          {Math.floor(classTimerLeft / 60)}:{String(classTimerLeft % 60).padStart(2, '0')}
                        </span>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      {[60, 120, 300].map((sec) => (
                        <button
                          key={sec}
                          type="button"
                          style={{ ...stageBtn(false, 'default'), flex: 1, padding: 0 }}
                          onClick={() => setClassTimerLeft(sec)}
                        >
                          {sec / 60}m
                        </button>
                      ))}
                      {classTimerLeft !== null && (
                        <button
                          type="button"
                          style={stageBtn(false, 'ghost')}
                          onClick={() => setClassTimerLeft(null)}
                        >
                          Reset
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {stageTab === 'people' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div style={stageCardStyle}>
                    <span className="mono" style={{ fontSize: 11, color: '#CBD5E1' }}>
                      RAISED HANDS ({meet.raisedHands.length})
                    </span>
                    {meet.raisedHands.length === 0 ? (
                      <div style={{ fontSize: 12, color: '#94A3B8' }}>
                        No raised hands. Student microphones remain locked until you allow them to speak.
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        {meet.raisedHands.map((h) => {
                          const isAllowed = meet.allowedSpeakers.has(h.studentId);
                          return (
                            <div
                              key={h.studentId}
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                gap: 6,
                                padding: '8px 10px',
                                borderRadius: 10,
                                background: 'rgba(255,255,255,0.06)',
                                border: '1px solid rgba(255,255,255,0.1)',
                              }}
                            >
                              <span style={{ fontSize: 12, fontWeight: 500 }}>{h.name}</span>
                              <div style={{ display: 'flex', gap: 4 }}>
                                {isAllowed ? (
                                  <button
                                    type="button"
                                    style={{ ...stageBtn(false, 'danger'), height: 26, padding: '0 8px', fontSize: 11 }}
                                    onClick={() => void meet.revokeStudentMic(h.studentId)}
                                  >
                                    Revoke Mic
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    style={{ ...stageBtn(false, 'teal'), height: 26, padding: '0 8px', fontSize: 11 }}
                                    onClick={() => void meet.allowStudentToSpeak(h.studentId)}
                                  >
                                    Allow Mic
                                  </button>
                                )}
                                <button
                                  type="button"
                                  style={{ ...stageBtn(false, 'ghost'), height: 26, padding: '0 8px', fontSize: 11 }}
                                  onClick={() => meet.clearHand(h.studentId)}
                                  title="Dismiss"
                                >
                                  ×
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div style={stageCardStyle}>
                    <span className="mono" style={{ fontSize: 11, color: '#CBD5E1' }}>
                      STUDENT CAMERAS ({meet.studentStreams.size})
                    </span>
                    {meet.studentStreams.size === 0 ? (
                      <div style={{ fontSize: 12, color: '#94A3B8' }}>
                        Live student camera feeds appear here when students join fullscreen.
                      </div>
                    ) : (
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                        {Array.from(meet.studentStreams.entries()).map(([sid, sStream]) => {
                          const prof = profileMap.get(sid);
                          const isSpk = meet.allowedSpeakers.has(sid);
                          return (
                            <div
                              key={sid}
                              style={{
                                borderRadius: 10,
                                overflow: 'hidden',
                                border: isSpk ? '2px solid #34D399' : '1px solid rgba(255,255,255,0.16)',
                                background: '#000',
                              }}
                            >
                              <video
                                autoPlay
                                playsInline
                                muted={!isSpk}
                                ref={(el) => {
                                  if (el && el.srcObject !== sStream) el.srcObject = sStream;
                                }}
                                style={{ width: '100%', height: 78, objectFit: 'cover', display: 'block' }}
                              />
                              <div
                                style={{
                                  padding: '4px 6px',
                                  fontSize: 10,
                                  display: 'flex',
                                  justifyContent: 'space-between',
                                  alignItems: 'center',
                                  background: 'rgba(15,23,42,0.9)',
                                }}
                              >
                                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {prof?.full_name ?? 'Student'}
                                </span>
                                {isSpk && (
                                  <button
                                    type="button"
                                    style={{ background: 'none', border: 'none', color: '#FCA5A5', cursor: 'pointer', fontSize: 10 }}
                                    onClick={() => void meet.revokeStudentMic(sid)}
                                  >
                                    Mute
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {stageTab === 'attendance' && (
                <div style={stageCardStyle}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    <span className="mono" style={{ fontSize: 11, color: '#CBD5E1' }}>
                      PRESENT {attendanceSummary.presentCount} · ABSENT {attendanceSummary.absentCount}
                    </span>
                    {attendanceSummary.rows.length > 0 && (
                      <button
                        type="button"
                        style={{ ...stageBtn(false, 'default'), height: 26, padding: '0 8px', fontSize: 11 }}
                        onClick={() =>
                          downloadCsv(
                            `${course.code}-${activeActivity.title.replace(/[^a-zA-Z0-9_-]+/g, '_')}-attendance.csv`,
                            ['Roll No', 'Student Name', 'Status', 'Joined At', 'Left Early At'],
                            attendanceSummary.rows.map((r) => [
                              r.roll || '—',
                              r.name,
                              r.status,
                              r.joinedAt ? formatDateTimeIst(r.joinedAt) : '—',
                              r.leftAt ? formatDateTimeIst(r.leftAt) : '—',
                            ]),
                          )
                        }
                      >
                        CSV
                      </button>
                    )}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 420, overflowY: 'auto' }}>
                    {attendanceSummary.rows.map((row) => (
                      <div
                        key={row.id}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 8,
                          padding: '6px 8px',
                          borderRadius: 8,
                          background: 'rgba(255,255,255,0.04)',
                          fontSize: 12,
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 500 }}>
                            {row.name}
                          </div>
                          <div className="mono" style={{ fontSize: 10, color: '#94A3B8' }}>
                            {row.roll || '—'}
                          </div>
                        </div>
                        <span
                          className="mono"
                          style={{
                            fontSize: 10,
                            padding: '2px 7px',
                            borderRadius: 999,
                            background:
                              row.status === 'Present'
                                ? 'rgba(16, 185, 129, 0.2)'
                                : row.status === 'Not joined'
                                  ? 'rgba(148, 163, 184, 0.2)'
                                  : 'rgba(239, 68, 68, 0.2)',
                            color:
                              row.status === 'Present'
                                ? '#34D399'
                                : row.status === 'Not joined'
                                  ? '#CBD5E1'
                                  : '#FCA5A5',
                          }}
                        >
                          {row.status}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </aside>
          </div>
        </div>
      )}
    </div>
  );
}
