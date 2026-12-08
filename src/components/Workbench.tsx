import { lazy, Suspense, useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react';
import type { EditorView } from '@codemirror/view';
import { errorMessage } from '../lib/errors';
import { formatTimeIst } from '../lib/format';
import { fileForLang, labelForLang, starterForLang, type SupportedLang } from '../lib/logic/starters';
import { safeGetItem, safeSetItem } from '../lib/safeStorage';
import { fn } from '../lib/supabase';
import { CodeKeysBar } from './CodeKeysBar';

export function matchWorkbenchShortcut(e: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}): 'run' | 'submit' | null {
  if (!(e.ctrlKey || e.metaKey) || e.key !== 'Enter') return null;
  return e.shiftKey ? 'submit' : 'run';
}
import type {
  NotificationRow,
  QuestionRow,
  SubmissionRow,
  TestAttemptRow,
  TestCaseRow,
} from '../lib/types';

const LazyCodeEditor = lazy(() => import('./CodeEditor'));

/**
 * Parse GCC/Clang/Python/Java compile output that embeds file:line:col: level: msg entries.
 * Returns a formatted string with clean line references for the console.
 */
function formatCompileError(raw: string): string {
  if (!raw) return 'Compilation error (no output).';
  // Matches: filename:line:col: (error|warning|note|fatal error): message
  const linePattern = /^([^:\n]+):(\d+):(\d+):\s*(error|warning|note|fatal error):\s*(.+)$/gm;
  const entries: { line: number; col: number; level: string; msg: string }[] = [];
  for (const m of raw.matchAll(linePattern)) {
    entries.push({ line: parseInt(m[2] ?? '0', 10), col: parseInt(m[3] ?? '0', 10), level: m[4] ?? 'error', msg: m[5] ?? '' });
  }
  if (entries.length === 0) {
    return `Compile error:\n${raw}`;
  }
  const errorCount = entries.filter((e) => e.level.includes('error')).length;
  const warnCount = entries.filter((e) => e.level === 'warning').length;
  const header = `Compile error — ${errorCount} error(s), ${warnCount} warning(s):\n`;
  const formatted = entries
    .map((e) => `  Line ${e.line}, Col ${e.col}  [${e.level.toUpperCase()}]  ${e.msg}`)
    .join('\n');
  return header + formatted + '\n\n--- Raw output ---\n' + raw;
}

export interface WorkbenchHandle {
  submitQuestionById: (questionId: string, notifyParent?: boolean) => Promise<boolean>;
  flushDraft: () => Promise<boolean>;
}

export interface WorkbenchQuestion {
  question: QuestionRow;
  visibleTests: TestCaseRow[];
  hiddenCount: number;
}

interface VisibleVerdict {
  ord: number;
  input: string;
  expected: string;
  actual: string;
  passed: boolean;
  status: string;
  time_ms: number;
}

interface RunResponse {
  mode: 'run' | 'submit';
  verdict: string;
  runtime_ms: number;
  memory_kb: number;
  compile_error: string | null;
  visible_passed: number;
  visible_total: number;
  hidden_passed: number;
  hidden_total: number;
  visible_results: VisibleVerdict[];
  hidden_summary: { passed: number; total: number };
}

export function Workbench({
  mode,
  runContext = 'lab',
  paperId,
  title,
  allowedLangs,
  questions,
  initialDrafts,
  initialSubmissions,
  preAttempt,
  postAttempt,
  hints,
  sessionEndsLabel,
  onSaveDraft,
  onRunCompleted,
  onOpenPostTest,
  onExit,
  sequentialLock = false,
  unlockedUpTo,
  lockedIndices,
  activeIdx,
  onActiveIdxChange,
  timerLabel,
  timerSlot,
  exitLabel = 'Exit',
  workbenchRef,
  onQuestionSubmitted,
  autoSubmitTrigger = 0,
}: {
  mode: 'lab' | 'preview';
  runContext?: 'lab' | 'exam' | 'instant' | 'practice';
  paperId?: string;
  title: string;
  allowedLangs: readonly string[];
  questions: readonly WorkbenchQuestion[];
  initialDrafts: ReadonlyMap<string, string>;
  initialSubmissions: readonly SubmissionRow[];
  preAttempt?: TestAttemptRow | null;
  postAttempt?: TestAttemptRow | null;
  hints?: readonly NotificationRow[];
  sessionEndsLabel?: string;
  onSaveDraft?: (questionId: string, lang: SupportedLang, code: string) => Promise<void>;
  onRunCompleted?: () => void;
  onOpenPostTest?: () => void;
  onExit: () => void;
  sequentialLock?: boolean;
  unlockedUpTo?: number;
  lockedIndices?: ReadonlySet<number>;
  activeIdx?: number;
  onActiveIdxChange?: (idx: number) => void;
  timerLabel?: string | null;
  timerSlot?: ReactNode;
  exitLabel?: string;
  workbenchRef?: Ref<WorkbenchHandle>;
  onQuestionSubmitted?: (questionId: string, idx: number) => void;
  autoSubmitTrigger?: number;
}) {
  const isPreview = mode === 'preview';
  const langs = (allowedLangs.length > 0 ? allowedLangs : ['c']) as SupportedLang[];

  const [internalQi, setInternalQi] = useState(0);
  const qi = activeIdx ?? internalQi;
  const setQi = (idx: number) => {
    setInternalQi(idx);
    onActiveIdxChange?.(idx);
  };
  const isQuestionLocked = Boolean(lockedIndices?.has(qi));
  const [langByQ, setLangByQ] = useState<Map<string, SupportedLang>>(() => new Map());
  const [codeMap, setCodeMap] = useState<Map<string, string>>(() => new Map(initialDrafts));
  const [runOutputs, setRunOutputs] = useState<Map<string, RunResponse>>(() => new Map());
  const [busyMode, setBusyMode] = useState<'run' | 'submit' | null>(null);
  const [saveLabel, setSaveLabel] = useState<string>(isPreview ? 'read-only preview' : 'saved');
  const [isOnline, setIsOnline] = useState<boolean>(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
  const [actionErr, setActionErr] = useState<string | null>(null);
  const [mobileTab, setMobileTab] = useState<'problem' | 'code' | 'output'>('code');
  const [editorView, setEditorView] = useState<EditorView | null>(null);
  const [editorFocused, setEditorFocused] = useState(false);
  const qTabsRef = useRef<HTMLDivElement | null>(null);

  const [lineWrapping, setLineWrapping] = useState<boolean>(() => {
    const saved = safeGetItem('xeio_editor_wrap');
    if (saved === '1') return true;
    if (saved === '0') return false;
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(pointer: coarse)').matches
      : false;
  });

  const [fontSize, setFontSize] = useState<number>(() => {
    const raw = Number(safeGetItem('xeio_editor_font_size'));
    return Number.isFinite(raw) && raw >= 12 && raw <= 18 ? raw : 13;
  });

  const [problemWidth, setProblemWidth] = useState<number | null>(() => {
    const raw = Number(safeGetItem('xeio_wb_problem_w'));
    return Number.isFinite(raw) && raw >= 240 && raw <= 680 ? raw : null;
  });

  const [consoleHeight, setConsoleHeight] = useState<number>(() => {
    const raw = Number(safeGetItem('xeio_wb_console_h'));
    return Number.isFinite(raw) && raw >= 100 && raw <= 420 ? raw : 160;
  });

  const splitRef = useRef<HTMLDivElement>(null);
  const editorPaneRef = useRef<HTMLDivElement>(null);

  const dirtyRef = useRef<Set<string>>(new Set());
  const failCountRef = useRef(0);
  const debounceTimerRef = useRef<number | null>(null);
  const maxWaitTimerRef = useRef<number | null>(null);
  const sessionBackupPrefix = paperId ? `xeio_wb_draft_${paperId}_` : null;

  const activeItem = questions[qi] ?? questions[0] ?? null;
  const activeQ = activeItem?.question ?? null;
  const activeLang: SupportedLang =
    (activeQ ? langByQ.get(activeQ.id) : undefined) ?? langs[0] ?? 'c';

  const getCode = (q: QuestionRow | null, lg: SupportedLang): string => {
    if (!q) return starterForLang(lg);
    const key = `${q.id}:${lg}`;
    if (codeMap.has(key)) return codeMap.get(key)!;
    if (initialDrafts.has(key)) return initialDrafts.get(key)!;
    if (sessionBackupPrefix) {
      const backed = safeGetItem(`${sessionBackupPrefix}${key}`, 'session');
      if (backed !== null) return backed;
    }
    const starterMap = new Map<string, string>(Object.entries(q.starter_code ?? {}));
    return starterMap.get(lg) || starterForLang(lg);
  };

  const currentCode = getCode(activeQ, activeLang);

  const saveKeyNow = async (qId: string, lg: SupportedLang, code: string) => {
    if (isPreview || !onSaveDraft) return;
    const key = `${qId}:${lg}`;
    dirtyRef.current.delete(key);
    setSaveLabel('Saving…');
    try {
      await onSaveDraft(qId, lg, code);
      failCountRef.current = 0;
      const nowStr = new Date().toLocaleTimeString('en-IN', { hour12: false });
      setSaveLabel(`Saved at ${nowStr}`);
    } catch {
      dirtyRef.current.add(key);
      failCountRef.current += 1;
      setSaveLabel(failCountRef.current >= 2 ? 'Save failed — check connection' : 'Save failed');
    }
  };

  const flushAllDirty = () => {
    if (isPreview || !onSaveDraft) return;
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (maxWaitTimerRef.current !== null) {
      window.clearTimeout(maxWaitTimerRef.current);
      maxWaitTimerRef.current = null;
    }
    for (const item of questions) {
      const q = item.question;
      const lg: SupportedLang = langByQ.get(q.id) ?? langs[0] ?? 'c';
      const key = `${q.id}:${lg}`;
      if (!dirtyRef.current.has(key)) continue;
      void saveKeyNow(q.id, lg, getCode(q, lg));
    }
  };

  // Flush dirty drafts on question change, tab hide, pagehide, and unmount
  useEffect(() => {
    return () => {
      flushAllDirty();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qi]);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    if (isPreview || !onSaveDraft) return;
    const onVis = () => {
      if (document.visibilityState === 'hidden') flushAllDirty();
    };
    const onHide = () => flushAllDirty();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', onHide);
      flushAllDirty();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPreview, onSaveDraft]);

  function handleCodeChange(nextCode: string) {
    if (!activeQ || isPreview) return;
    const key = `${activeQ.id}:${activeLang}`;
    dirtyRef.current.add(key);
    setSaveLabel('Unsaved');
    if (sessionBackupPrefix) {
      safeSetItem(`${sessionBackupPrefix}${key}`, nextCode, 'session');
    }
    setCodeMap((prev) => new Map(prev).set(key, nextCode));

    if (onSaveDraft) {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        if (maxWaitTimerRef.current !== null) {
          window.clearTimeout(maxWaitTimerRef.current);
          maxWaitTimerRef.current = null;
        }
        if (dirtyRef.current.has(key)) {
          void saveKeyNow(activeQ.id, activeLang, nextCode);
        }
      }, 2000);

      if (maxWaitTimerRef.current === null) {
        maxWaitTimerRef.current = window.setTimeout(() => {
          maxWaitTimerRef.current = null;
          if (debounceTimerRef.current !== null) {
            window.clearTimeout(debounceTimerRef.current);
            debounceTimerRef.current = null;
          }
          if (dirtyRef.current.has(key)) {
            void saveKeyNow(activeQ.id, activeLang, nextCode);
          }
        }, 10_000);
      }
    }
  }

  function handleResetCode() {
    if (!activeQ || isPreview) return;
    if (!window.confirm(`Reset ${fileForLang(activeLang)} to the starter template?`)) return;
    const starter = starterForLang(activeLang);
    const key = `${activeQ.id}:${activeLang}`;
    dirtyRef.current.add(key);
    setSaveLabel('unsaved');
    setCodeMap((prev) => new Map(prev).set(key, starter));
    setRunOutputs((prev) => {
      const next = new Map(prev);
      next.delete(activeQ.id);
      return next;
    });
    setActionErr(null);
  }

  async function execute(runMode: 'run' | 'submit') {
    if (!activeQ || isPreview) return;
    setActionErr(null);
    setBusyMode(runMode);
    const key = `${activeQ.id}:${activeLang}`;
    const code = getCode(activeQ, activeLang);

    try {
      if (onSaveDraft && dirtyRef.current.has(key)) {
        dirtyRef.current.delete(key);
        await onSaveDraft(activeQ.id, activeLang, code);
        setSaveLabel('saved');
      }

      const res = await fn<RunResponse>('run-code', {
        question_id: activeQ.id,
        lang: activeLang,
        code,
        mode: runMode,
        context: runContext,
        ...(paperId ? { paper_id: paperId } : {}),
      });
      setRunOutputs((prev) => new Map(prev).set(activeQ.id, res));
      // Always persist last-executed code immediately after a successful run/submit
      if (onSaveDraft) {
        dirtyRef.current.delete(key);
        setSaveLabel('saving…');
        try {
          await onSaveDraft(activeQ.id, activeLang, code);
          setSaveLabel('saved');
        } catch {
          setSaveLabel('save failed');
        }
      }
      onRunCompleted?.();
      if (runMode === 'submit') {
        onQuestionSubmitted?.(activeQ.id, qi);
      }
      setMobileTab('output');
    } catch (err) {
      setActionErr(errorMessage(err));
      setMobileTab('output');
    } finally {
      setBusyMode(null);
    }
  }

  const lastTriggerRef = useRef(0);
  useEffect(() => {
    if (autoSubmitTrigger > lastTriggerRef.current) {
      lastTriggerRef.current = autoSubmitTrigger;
      void execute('submit');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoSubmitTrigger]);

  useImperativeHandle(workbenchRef, () => ({
    async submitQuestionById(questionId: string, notifyParent = false): Promise<boolean> {
      if (isPreview) return false;
      const targetIdx = questions.findIndex((item) => item.question.id === questionId);
      const targetItem = targetIdx >= 0 ? questions[targetIdx] : null;
      if (!targetItem) return false;
      const targetQ = targetItem.question;
      const targetLang: SupportedLang = langByQ.get(targetQ.id) ?? langs[0] ?? 'c';
      const code = getCode(targetQ, targetLang);
      const key = `${targetQ.id}:${targetLang}`;
      setActionErr(null);
      setBusyMode('submit');
      try {
        if (onSaveDraft && dirtyRef.current.has(key)) {
          dirtyRef.current.delete(key);
          await onSaveDraft(targetQ.id, targetLang, code);
          setSaveLabel('saved');
        }
        const res = await fn<RunResponse>('run-code', {
          question_id: targetQ.id,
          lang: targetLang,
          code,
          mode: 'submit',
          context: runContext,
          ...(paperId ? { paper_id: paperId } : {}),
        });
        setRunOutputs((prev) => new Map(prev).set(targetQ.id, res));
        if (onSaveDraft) {
          dirtyRef.current.delete(key);
          try {
            await onSaveDraft(targetQ.id, targetLang, code);
            setSaveLabel('saved');
          } catch {
            setSaveLabel('save failed');
          }
        }
        onRunCompleted?.();
        if (notifyParent) {
          onQuestionSubmitted?.(targetQ.id, targetIdx);
        }
        setMobileTab('output');
        return true;
      } catch (err) {
        setActionErr(errorMessage(err));
        setMobileTab('output');
        return false;
      } finally {
        setBusyMode(null);
      }
    },
    async flushDraft(): Promise<boolean> {
      if (isPreview || !onSaveDraft) return true;
      let ok = true;
      for (const item of questions) {
        const q = item.question;
        const lg: SupportedLang = langByQ.get(q.id) ?? langs[0] ?? 'c';
        const key = `${q.id}:${lg}`;
        if (!dirtyRef.current.has(key)) continue;
        const code = getCode(q, lg);
        dirtyRef.current.delete(key);
        try {
          await onSaveDraft(q.id, lg, code);
          setSaveLabel('saved');
        } catch {
          dirtyRef.current.add(key);
          setSaveLabel('save failed');
          ok = false;
        }
      }
      return ok;
    },
  }));

  const questionStatus = (qId: string, hidTotal: number) => {
    const liveOut = runOutputs.get(qId);
    const mySubs = initialSubmissions.filter((s) => s.question_id === qId);
    const maxHid = Math.max(
      liveOut?.hidden_passed ?? 0,
      ...mySubs.map((s) => s.hidden_passed),
    );
    const maxVis = Math.max(
      liveOut?.visible_passed ?? 0,
      ...mySubs.map((s) => s.visible_passed),
    );
    const reqHid = Math.max(hidTotal, 1);
    if (maxHid >= reqHid) return 'all';
    if (maxVis > 0) return 'visible';
    return 'none';
  };

  const allHiddenPassed =
    questions.length > 0 &&
    questions.every((item) => questionStatus(item.question.id, item.hiddenCount) === 'all');

  const activeRunOut = activeQ ? runOutputs.get(activeQ.id) : undefined;
  const activeLastSub = activeQ
    ? initialSubmissions.find((s) => s.question_id === activeQ.id)
    : undefined;
  const latestHiddenPassed = Math.max(
    activeRunOut?.hidden_passed ?? 0,
    activeLastSub?.hidden_passed ?? 0,
  );
  const activeHidTotal = activeItem?.hiddenCount ?? activeRunOut?.hidden_total ?? 3;

  const consoleText = (() => {
    if (actionErr) return `Error: ${actionErr}`;
    if (!activeRunOut) {
      if (activeLastSub) {
        return `$ last ${activeLastSub.mode} (${activeLastSub.lang}) · verdict ${activeLastSub.verdict}\nVisible ${activeLastSub.visible_passed}/${activeLastSub.visible_total}\nHidden  ${activeLastSub.hidden_passed}/${activeLastSub.hidden_total}  (inputs are not shown)\nRuntime ${activeLastSub.runtime_ms} ms`;
      }
      return `${labelForLang(activeLang)} · ${fileForLang(activeLang)}\nPress Run to execute the visible test cases, or Submit to evaluate all tests.`;
    }
    if (activeRunOut.compile_error) {
      return formatCompileError(activeRunOut.compile_error);
    }
    if (activeRunOut.mode === 'run') {
      const lines = activeRunOut.visible_results.map(
        (v) =>
          `Test ${v.ord}  ${v.passed ? 'PASSED' : `FAILED (${v.status})`}\n  input:    ${v.input}\n  expected: ${v.expected}\n  output:   ${v.actual}`,
      );
      lines.push(
        `\nVisible ${activeRunOut.visible_passed}/${activeRunOut.visible_total} passed (${activeRunOut.runtime_ms} ms). Submit to test hidden cases.`,
      );
      return lines.join('\n');
    }
    return `Submit result (${activeRunOut.verdict})\n\nVisible ${activeRunOut.visible_passed}/${activeRunOut.visible_total}\nHidden  ${activeRunOut.hidden_passed}/${activeRunOut.hidden_total}  (inputs stay hidden)\nRuntime ${activeRunOut.runtime_ms} ms · Memory ${activeRunOut.memory_kb} KB`;
  })();

  const latestHint = hints && hints.length > 0 ? hints[0]! : null;

  return (
    <section
      aria-label="Live lab workspace"
      className="dark-surface workbench-root"
      onKeyDown={(e) => {
        const sc = matchWorkbenchShortcut(e);
        if (!sc || isPreview || isQuestionLocked || busyMode !== null || !activeQ) return;
        e.preventDefault();
        void execute(sc);
      }}
      style={{
        height: '100dvh',
        minHeight: 540,
        display: 'flex',
        flexDirection: 'column',
        background: '#141413',
        color: '#E8E6DF',
      }}
    >
      <header
        style={{
          minHeight: 44,
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 10,
          padding: '6px 14px',
          borderBottom: '1px solid #2C2B28',
        }}
      >
        <strong style={{ fontSize: 14, color: '#FFFFFF' }}>{title}</strong>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginLeft: 4, minWidth: 0, maxWidth: '100%', flex: '1 1 560px' }}>
          {questions.length > 6 ? (
            <button
              type="button"
              aria-label="Scroll questions left"
              onClick={() => qTabsRef.current?.scrollBy({ left: -220, behavior: 'smooth' })}
              style={{
                minHeight: 28,
                padding: '0 8px',
                border: '1px solid #3A3936',
                borderRadius: 9999,
                background: '#1F1F1D',
                color: '#E5E5EA',
                cursor: 'pointer',
                flexShrink: 0,
                fontSize: 13,
              }}
            >
              ‹
            </button>
          ) : null}
          <div
            ref={qTabsRef}
            onWheel={(e) => {
              if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && qTabsRef.current) {
                qTabsRef.current.scrollLeft += e.deltaY;
              }
            }}
            style={{
              display: 'flex',
              gap: 4,
              overflowX: 'auto',
              minWidth: 0,
              flex: '1 1 auto',
              scrollbarWidth: 'none',
            }}
          >
            {questions.map((item, idx) => {
              const st = questionStatus(item.question.id, item.hiddenCount);
              const dotColor =
                st === 'all' ? '#5FB3A1' : st === 'visible' ? '#E8A26B' : '#57554F';
              const selected = idx === qi;
              const tabDisabled = sequentialLock && idx > (unlockedUpTo ?? 0);
              return (
                <button
                  key={item.question.id}
                  type="button"
                  aria-pressed={selected}
                  disabled={tabDisabled}
                  title={tabDisabled ? 'Submit current question first to unlock' : undefined}
                  onClick={() => {
                    if (!tabDisabled) setQi(idx);
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    minHeight: 30,
                    padding: '0 10px',
                    border: 0,
                    borderRadius: 5,
                    cursor: tabDisabled ? 'not-allowed' : 'pointer',
                    opacity: tabDisabled ? 0.45 : 1,
                    fontSize: 13,
                    background: selected ? '#2C2B28' : 'transparent',
                    color: selected ? '#FFFFFF' : '#A8A69E',
                    whiteSpace: 'nowrap',
                    flexShrink: 0,
                  }}
                >
                  <span
                    aria-hidden="true"
                    style={{ width: 7, height: 7, borderRadius: '50%', background: dotColor }}
                  />
                  <span>Question {idx + 1}</span>
                </button>
              );
            })}
          </div>
          {questions.length > 6 ? (
            <button
              type="button"
              aria-label="Scroll questions right"
              onClick={() => qTabsRef.current?.scrollBy({ left: 220, behavior: 'smooth' })}
              style={{
                minHeight: 28,
                padding: '0 8px',
                border: '1px solid #3A3936',
                borderRadius: 9999,
                background: '#1F1F1D',
                color: '#E5E5EA',
                cursor: 'pointer',
                flexShrink: 0,
                fontSize: 13,
              }}
            >
              ›
            </button>
          ) : null}
        </div>

        <div style={{ flexBasis: '100%', height: 0 }} />

        <div className="lab-status-row" style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
        <label
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            fontSize: 12,
            color: '#A8A69E',
            flexShrink: 0,
          }}
        >
          <span>Language</span>
          <select
            aria-label="Language"
            value={activeLang}
            onChange={(e) => {
              if (!activeQ) return;
              const nextLang = e.target.value as SupportedLang;
              setLangByQ((prev) => new Map(prev).set(activeQ.id, nextLang));
            }}
            style={{
              height: 28,
              padding: '0 6px',
              border: '1px solid #3A3936',
              borderRadius: 5,
              background: '#1F1F1D',
              color: '#E8E6DF',
              fontSize: 12.5,
            }}
          >
            {langs.map((lg) => (
              <option key={lg} value={lg}>
                {labelForLang(lg)}
              </option>
            ))}
          </select>
        </label>
        {!isPreview && preAttempt ? (
          <span
            className="mono"
            style={{
              fontSize: 11,
              padding: '2px 8px',
              borderRadius: 4,
              background: '#2C2B28',
              color: preAttempt.submitted_at ? '#9FE0BC' : '#CFCDC5',
            }}
          >
            {preAttempt.submitted_at
              ? `Pre-test ${preAttempt.score ?? 0}/5 · closed`
              : 'Pre-test in progress'}
          </span>
        ) : null}

        {!isPreview && runContext === 'lab' ? (
          <span
            className="mono"
            style={{
              fontSize: 11,
              padding: '2px 8px',
              borderRadius: 4,
              background: '#2C2B28',
              color: allHiddenPassed || postAttempt?.submitted_at ? '#9FE0BC' : '#A8A69E',
            }}
          >
            {postAttempt?.submitted_at
              ? `Post-test ${postAttempt.score ?? 0}/5`
              : allHiddenPassed
                ? 'Post-test open'
                : 'Post-test locked'}
          </span>
        ) : isPreview ? (
          <span
            className="mono"
            style={{
              fontSize: 11,
              padding: '2px 8px',
              borderRadius: 4,
              background: '#3A2618',
              color: '#FFB48A',
            }}
          >
            Preview mode
          </span>
        ) : null}

        {timerSlot ? (
          timerSlot
        ) : timerLabel ? (
          <span
            className="mono"
            style={{
              fontSize: 11.5,
              fontWeight: 700,
              padding: '2px 8px',
              borderRadius: 4,
              background: '#3A2618',
              color: '#FFB48A',
            }}
          >
            {timerLabel}
          </span>
        ) : null}

        {!isOnline ? (
          <span
            className="mono"
            role="status"
            style={{
              fontSize: 11,
              fontWeight: 700,
              padding: '2px 8px',
              borderRadius: 4,
              background: '#5B1A18',
              color: '#FCA5A5',
            }}
          >
            Offline · saving locally
          </span>
        ) : null}

        {sessionEndsLabel ? (
          <span
            className="mono"
            style={{
              fontSize: 11,
              padding: '2px 8px',
              borderRadius: 4,
              background: '#2C2B28',
              color: '#CFCDC5',
            }}
          >
            {sessionEndsLabel}
          </span>
        ) : null}
        </div>

        <div className="workbench-actions" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <button
          type="button"
          disabled={isPreview || isQuestionLocked || busyMode !== null || !activeQ}
          onClick={handleResetCode}
          style={{
            minHeight: 32,
            padding: '0 12px',
            border: '1px solid #3A3936',
            borderRadius: 5,
            background: '#1F1F1D',
            color: '#CFCDC5',
            fontSize: 12.5,
            cursor: isPreview || isQuestionLocked ? 'not-allowed' : 'pointer',
            opacity: isPreview || isQuestionLocked ? 0.55 : 1,
          }}
        >
          Reset
        </button>
        <button
          type="button"
          title="Run visible tests (Ctrl/Cmd+Enter)"
          disabled={isPreview || isQuestionLocked || busyMode !== null || !activeQ}
          onClick={() => void execute('run')}
          style={{
            minHeight: 32,
            padding: '0 14px',
            border: '1px solid #3A3936',
            borderRadius: 5,
            background: '#1F1F1D',
            color: '#E8E6DF',
            fontSize: 13,
            cursor: isPreview || isQuestionLocked ? 'not-allowed' : 'pointer',
            opacity: isPreview || isQuestionLocked ? 0.55 : 1,
          }}
        >
          {busyMode === 'run' ? 'Running…' : 'Run'}
        </button>
        <button
          type="button"
          title="Submit all tests (Ctrl/Cmd+Shift+Enter)"
          disabled={isPreview || isQuestionLocked || busyMode !== null || !activeQ}
          onClick={() => void execute('submit')}
          style={{
            minHeight: 32,
            padding: '0 14px',
            border: 0,
            borderRadius: 5,
            background: '#0E5E52',
            color: '#FFFFFF',
            fontSize: 13,
            fontWeight: 600,
            cursor: isPreview || isQuestionLocked ? 'not-allowed' : 'pointer',
            opacity: isPreview || isQuestionLocked ? 0.55 : 1,
          }}
        >
          {busyMode === 'submit' ? 'Submitting…' : isQuestionLocked ? 'Submitted' : 'Submit'}
        </button>
        <button
          type="button"
          onClick={onExit}
          style={{
            minHeight: 32,
            marginLeft: 10,
            padding: '0 10px',
            border: '1px solid #3A3936',
            borderRadius: 5,
            background: 'transparent',
            color: '#CFCDC5',
            fontSize: 12,
            cursor: 'pointer',
          }}
        >
          {exitLabel}
        </button>
        </div>
      </header>

      {isPreview ? (
        <div
          role="status"
          style={{
            padding: '8px 14px',
            background: 'var(--assist-tint, #FFF1E8)',
            color: '#7A3410',
            borderBottom: '1px solid #E2E0D8',
            fontSize: 12,
            fontWeight: 500,
          }}
        >
          Preview as student (read-only) — Run, Submit and Save are disabled.
        </div>
      ) : null}

      <div role="tablist" aria-label="Workbench panes" className="workbench-mobile-tabs">
        {(['problem', 'code', 'output'] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={mobileTab === tab}
            className={`workbench-mobile-tab${mobileTab === tab ? ' active' : ''}`}
            onClick={() => setMobileTab(tab)}
          >
            {tab === 'problem' ? 'Problem' : tab === 'code' ? 'Code' : 'Output'}
          </button>
        ))}
      </div>

      <div ref={splitRef} className="workbench-split" style={{ flex: 1, minHeight: 0, display: 'flex', flexWrap: 'nowrap' }}>
        <aside
          aria-label="Problem statement"
          tabIndex={0}
          className={`workbench-problem${mobileTab === 'problem' ? ' mobile-pane-active' : ' mobile-pane-hidden'}`}
          style={{
            flex: problemWidth ? `0 0 ${problemWidth}px` : '0 0 25%',
            minWidth: 240,
            overflowY: 'auto',
            background: 'var(--surface-alt, #FBFAF7)',
            color: 'var(--ink, #141413)',
            padding: '16px 18px',
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            borderRight: '1px solid #2C2B28',
          }}
        >
          {activeItem && activeQ ? (
            <>
              <div>
                <h1 style={{ fontSize: 17, fontWeight: 600 }}>
                  Q{qi + 1} · {activeQ.title}
                </h1>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                  <span className="chip chip-neutral">{activeQ.co_code}</span>
                  <span className="chip chip-neutral">{activeQ.difficulty}</span>
                  <span className="chip chip-neutral">
                    {activeItem.visibleTests.length} visible · {activeItem.hiddenCount} hidden
                  </span>
                </div>
              </div>

              {latestHint ? (
                <div
                  role="status"
                  style={{
                    padding: 10,
                    borderRadius: 5,
                    border: '1px solid #C2410C',
                    background: 'var(--assist-tint, #FFF1E8)',
                    color: 'var(--ink, #7A3410)',
                    fontSize: 12,
                  }}
                >
                  <strong>Hint from faculty · {formatTimeIst(latestHint.created_at)}</strong>
                  <div style={{ marginTop: 4 }}>{latestHint.body}</div>
                </div>
              ) : null}

              <p style={{ fontSize: 13, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>
                {activeQ.statement}
              </p>

              <div style={{ fontSize: 12, lineHeight: 1.6, color: 'var(--muted, #3D3C38)' }}>
                {activeQ.input_spec ? (
                  <div>
                    <strong>Input:</strong> {activeQ.input_spec}
                  </div>
                ) : null}
                {activeQ.output_spec ? (
                  <div>
                    <strong>Output:</strong> {activeQ.output_spec}
                  </div>
                ) : null}
                {activeQ.constraints ? (
                  <div>
                    <strong>Constraints:</strong> {activeQ.constraints}
                  </div>
                ) : null}
              </div>

              {activeItem.visibleTests.map((tc, idx) => {
                const verdict = activeRunOut?.visible_results.find((v) => v.ord === tc.ord);
                const stateLabel = verdict
                  ? verdict.passed
                    ? 'passed'
                    : 'failed'
                  : 'not run';
                const chipClass =
                  verdict && verdict.passed
                    ? 'chip chip-good'
                    : verdict
                      ? 'chip chip-bad'
                      : 'chip chip-neutral';

                return (
                  <div
                    key={tc.id}
                    style={{
                      flexShrink: 0,
                      border: '1px solid var(--border, #E2E0D8)',
                      borderRadius: 8,
                      overflow: 'hidden',
                      fontSize: 12,
                      background: 'var(--surface, #FFFFFF)',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '6px 10px',
                        background: 'var(--border-soft, #F1EFE9)',
                      }}
                    >
                      <strong>Visible test {idx + 1}</strong>
                      <span className={chipClass}>{stateLabel}</span>
                    </div>
                    <pre className="mono" style={{ margin: 0, padding: '8px 10px', whiteSpace: 'pre-wrap' }}>
                      Input:    {tc.input || '(empty)'}
                      {'\n'}Expected: {tc.expected}
                    </pre>
                  </div>
                );
              })}

              <div
                style={{
                  flexShrink: 0,
                  padding: 10,
                  border: '1px dashed var(--border, #D6D3C9)',
                  borderRadius: 8,
                  fontSize: 12,
                  color: 'var(--muted, #6B6A63)',
                }}
              >
                Hidden test cases: {latestHiddenPassed}/{activeHidTotal} passed. Their inputs and
                outputs stay hidden; you only see passed or failed.
              </div>

              {!isPreview && runContext === 'lab' ? (
                <div
                  style={{
                    padding: 12,
                    borderRadius: 8,
                    fontSize: 12,
                    border: `1px solid ${allHiddenPassed ? 'var(--teal, #0E5E52)' : 'var(--border, #D6D3C9)'}`,
                    background: allHiddenPassed ? 'var(--teal-tint, #E6F0EC)' : 'var(--surface, #F1EFE9)',
                    color: allHiddenPassed ? 'var(--teal, #0E5E52)' : 'var(--ink, #3D3C38)',
                  }}
                >
                  <strong>
                    {postAttempt?.submitted_at
                      ? `Post-test submitted · ${postAttempt.score ?? 0}/5`
                      : allHiddenPassed
                        ? 'Post-test open until 23:59'
                        : 'Post-test locked'}
                  </strong>
                  <div style={{ marginTop: 4 }}>
                    {postAttempt?.submitted_at
                      ? 'Completed for today.'
                      : allHiddenPassed
                        ? 'All hidden tests passed. Take 5 post-test MCQs now.'
                        : 'Opens when all hidden test cases of both questions pass.'}
                  </div>
                  {allHiddenPassed && !postAttempt?.submitted_at && onOpenPostTest ? (
                    <button
                      type="button"
                      className="btn btn-teal field-sm"
                      style={{ marginTop: 8 }}
                      onClick={onOpenPostTest}
                    >
                      Start post-test
                    </button>
                  ) : null}
                </div>
              ) : null}
            </>
          ) : (
            <div style={{ fontSize: 13, color: 'var(--muted)' }}>
              No active lab questions found for this session.
            </div>
          )}
        </aside>

        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize problem and editor panes"
          className="workbench-splitter-v"
          onPointerDown={(e) => {
            e.preventDefault();
            const container = splitRef.current;
            if (!container) return;
            const onMove = (ev: PointerEvent) => {
              const rect = container.getBoundingClientRect();
              const next = Math.max(240, Math.min(680, Math.round(ev.clientX - rect.left)));
              setProblemWidth(next);
              safeSetItem('xeio_wb_problem_w', String(next));
            };
            const onUp = () => {
              window.removeEventListener('pointermove', onMove);
              window.removeEventListener('pointerup', onUp);
            };
            window.addEventListener('pointermove', onMove);
            window.addEventListener('pointerup', onUp);
          }}
        />

        <div ref={editorPaneRef} className="workbench-editor-pane" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          <div
            className={`workbench-code-box${mobileTab === 'code' ? ' mobile-pane-active' : ' mobile-pane-hidden'}`}
            style={{
              flex: 1,
              minHeight: 0,
              display: 'flex',
              flexDirection: 'column',
              background: '#1B1B1A',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                padding: '0 12px',
                minHeight: 34,
                borderBottom: '1px solid #2C2B28',
                fontSize: 12,
                color: '#A8A69E',
                flexWrap: 'wrap',
              }}
            >
              <span
                className="mono"
                style={{ color: '#E8E6DF', padding: '5px 0', borderBottom: '2px solid #3FA9F5' }}
              >
                {fileForLang(activeLang)}
              </span>
              <span className="mono">{saveLabel}</span>
              <button
                type="button"
                title={lineWrapping ? 'Disable line wrap' : 'Enable line wrap'}
                aria-pressed={lineWrapping}
                onClick={() => {
                  const next = !lineWrapping;
                  setLineWrapping(next);
                  safeSetItem('xeio_editor_wrap', next ? '1' : '0');
                }}
                style={{
                  padding: '2px 8px',
                  fontSize: 11.5,
                  borderRadius: 4,
                  border: '1px solid #3A3936',
                  background: lineWrapping ? '#2C2B28' : 'transparent',
                  color: '#E8E6DF',
                  cursor: 'pointer',
                }}
              >
                Wrap: {lineWrapping ? 'On' : 'Off'}
              </button>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <button
                  type="button"
                  aria-label="A- Decrease editor font size"
                  title="Decrease editor font size"
                  disabled={fontSize <= 12}
                  onClick={() => {
                    const next = Math.max(12, fontSize - 1);
                    setFontSize(next);
                    safeSetItem('xeio_editor_font_size', String(next));
                  }}
                  style={{
                    padding: '2px 6px',
                    fontSize: 11.5,
                    borderRadius: 4,
                    border: '1px solid #3A3936',
                    background: 'transparent',
                    color: '#E8E6DF',
                    cursor: 'pointer',
                  }}
                >
                  A-
                </button>
                <span className="mono" style={{ fontSize: 11.5 }}>{fontSize}px</span>
                <button
                  type="button"
                  aria-label="A+ Increase editor font size"
                  title="Increase editor font size"
                  disabled={fontSize >= 18}
                  onClick={() => {
                    const next = Math.min(18, fontSize + 1);
                    setFontSize(next);
                    safeSetItem('xeio_editor_font_size', String(next));
                  }}
                  style={{
                    padding: '2px 6px',
                    fontSize: 11.5,
                    borderRadius: 4,
                    border: '1px solid #3A3936',
                    background: 'transparent',
                    color: '#E8E6DF',
                    cursor: 'pointer',
                  }}
                >
                  A+
                </button>
              </div>
              <span className="workbench-esc-hint" style={{ marginLeft: 'auto', fontSize: 11, color: '#8F8D85' }}>
                Esc then Tab leaves editor
              </span>
            </div>

            <Suspense
              fallback={
                <div style={{ padding: 14, color: '#A8A69E', fontSize: 12 }}>Loading editor…</div>
              }
            >
              <LazyCodeEditor
                lang={activeLang}
                value={currentCode}
                readOnly={isPreview}
                lineWrapping={lineWrapping}
                fontSize={fontSize}
                onChange={handleCodeChange}
                onEditorView={setEditorView}
                onFocusChange={setEditorFocused}
              />
            </Suspense>
          </div>

          <div
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize editor and console panes"
            className="workbench-splitter-h"
            onPointerDown={(e) => {
              e.preventDefault();
              const pane = editorPaneRef.current;
              if (!pane) return;
              const onMove = (ev: PointerEvent) => {
                const rect = pane.getBoundingClientRect();
                const next = Math.max(100, Math.min(420, Math.round(rect.bottom - ev.clientY)));
                setConsoleHeight(next);
                safeSetItem('xeio_wb_console_h', String(next));
              };
              const onUp = () => {
                window.removeEventListener('pointermove', onMove);
                window.removeEventListener('pointerup', onUp);
              };
              window.addEventListener('pointermove', onMove);
              window.addEventListener('pointerup', onUp);
            }}
          />

          <div
            aria-label="Execution console"
            className={`workbench-console-pane${mobileTab === 'output' ? ' mobile-pane-active' : ' mobile-pane-hidden'}`}
            style={{
              height: consoleHeight,
              minHeight: 100,
              display: 'flex',
              flexDirection: 'column',
              background: '#0B1120',
              borderTop: '1px solid #1E293B',
            }}
          >
            <div
              style={{
                display: 'flex',
                gap: 14,
                padding: '0 12px',
                height: 30,
                alignItems: 'center',
                background: '#131C31',
                borderBottom: '1px solid #1E293B',
                fontSize: 12,
              }}
            >
              <span style={{ color: '#F1F5F9', borderBottom: '2px solid #38BDF8', padding: '4px 0' }}>
                Console
              </span>
              <span className="mono" style={{ color: '#94A3B8' }}>
                {activeRunOut
                  ? `${activeRunOut.mode} · ${activeRunOut.verdict}`
                  : activeLastSub
                    ? `last ${activeLastSub.mode}`
                    : 'idle'}
              </span>
            </div>
            <pre
              role="log"
              aria-live="polite"
              className="mono"
              style={{
                flex: 1,
                margin: 0,
                padding: '10px 14px',
                overflow: 'auto',
                fontSize: 12,
                lineHeight: 1.65,
                color: actionErr ? '#FCA5A5' : '#E2E8F0',
                whiteSpace: 'pre-wrap',
              }}
            >
              {consoleText}
            </pre>
          </div>
        </div>
      </div>

      <CodeKeysBar editorView={editorView} visible={editorFocused && mobileTab === 'code'} />

      <div className="workbench-mobile-bar">
        <button
          type="button"
          disabled={isPreview || isQuestionLocked || busyMode !== null || !activeQ}
          onClick={handleResetCode}
          className="btn"
          style={{ minHeight: 44, padding: '0 10px', justifyContent: 'center', background: '#1F1F1D', color: '#CFCDC5', borderColor: '#3A3936' }}
        >
          Reset
        </button>
        <button
          type="button"
          disabled={isPreview || isQuestionLocked || busyMode !== null || !activeQ}
          onClick={() => void execute('run')}
          className="btn"
          style={{ flex: 1, minHeight: 44, justifyContent: 'center', background: '#1F1F1D', color: '#E8E6DF', borderColor: '#3A3936' }}
        >
          {busyMode === 'run' ? 'Running…' : 'Run'}
        </button>
        <button
          type="button"
          disabled={isPreview || isQuestionLocked || busyMode !== null || !activeQ}
          onClick={() => void execute('submit')}
          className="btn btn-teal"
          style={{ flex: 1, minHeight: 44, justifyContent: 'center' }}
        >
          {busyMode === 'submit' ? 'Submitting…' : isQuestionLocked ? 'Submitted' : 'Submit'}
        </button>
        <button
          type="button"
          onClick={onExit}
          className="btn"
          style={{ minHeight: 44, padding: '0 10px', justifyContent: 'center', background: 'transparent', color: '#CFCDC5', borderColor: '#3A3936' }}
        >
          Exit
        </button>
      </div>
    </section>
  );
}
