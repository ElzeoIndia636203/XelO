import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Banner, Card, Chip, ErrorState, Loading, Skeleton } from '../../../components/ui';
import { Workbench, type WorkbenchQuestion } from '../../../components/Workbench';
import { errorMessage } from '../../../lib/errors';
import { formatDateTimeIst } from '../../../lib/format';
import { enterFullscreen, exitFullscreen } from '../../../lib/fullscreen';
import {
  LANG_LABELS,
  LANG_ORDER,
  fileForLang,
  starterForLang,
  type SupportedLang,
} from '../../../lib/logic/starters';
import { fn, rpc } from '../../../lib/supabase';
import { StudentShell } from './StudentShell';

const LazyCodeEditor = lazy(() => import('../../../components/CodeEditor'));

interface SandboxRunResult {
  verdict: string;
  stdout: string;
  compile_error: string;
  runtime_ms: number;
  memory_kb: number;
}

const SANDBOX_DRAFT_PREFIX = 'xeio.practice_sandbox.v1';

function readSandboxDraft(lang: SupportedLang): string {
  try {
    const raw = window.localStorage.getItem(`${SANDBOX_DRAFT_PREFIX}:${lang}`);
    return raw !== null ? raw : starterForLang(lang);
  } catch {
    return starterForLang(lang);
  }
}

function writeSandboxDraft(lang: SupportedLang, code: string): void {
  try {
    window.localStorage.setItem(`${SANDBOX_DRAFT_PREFIX}:${lang}`, code);
  } catch {
    // ignore quota errors
  }
}

interface PracticeSetSummary {
  id: string;
  course_id: string;
  course_code: string;
  course_title: string;
  title: string;
  topic: string;
  co_code: string;
  allowed_langs: SupportedLang[];
  question_count: number;
  solved_count: number;
  updated_at: string;
}

interface PracticeSetDetail {
  id: string;
  course_id: string;
  course_code: string;
  course_title: string;
  title: string;
  topic: string;
  co_code: string;
  allowed_langs: SupportedLang[];
  solved_count: number;
  answers: Record<string, { lang?: SupportedLang; code?: string; solved?: boolean }>;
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
    co_code: string;
    visible_tests: Array<{ input: string; expected: string }>;
    hidden_count: number;
  }>;
}

export function StudentPracticePage() {
  const { setId } = useParams<{ setId?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const [list, setList] = useState<PracticeSetSummary[]>([]);
  const [detailsBySetId, setDetailsBySetId] = useState<Record<string, PracticeSetDetail>>({});
  const [detail, setDetail] = useState<PracticeSetDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');

  // Open Practice IDE (sandbox) state — available with no assigned questions required
  const [sbLang, setSbLang] = useState<SupportedLang>('python');
  const [sbCode, setSbCode] = useState<string>(() => readSandboxDraft('python'));
  const [sbStdin, setSbStdin] = useState<string>('');
  const [sbRunning, setSbRunning] = useState(false);
  const [sbExpanded, setSbExpanded] = useState(false);
  const [sbError, setSbError] = useState('');
  const [sbOutput, setSbOutput] = useState<SandboxRunResult | null>(null);

  function handleSelectSandboxLang(next: SupportedLang) {
    setSbLang(next);
    setSbCode(readSandboxDraft(next));
    setSbError('');
  }

  function handleChangeSandboxCode(next: string) {
    setSbCode(next);
    writeSandboxDraft(sbLang, next);
  }

  function handleResetSandbox() {
    const starter = starterForLang(sbLang);
    setSbCode(starter);
    writeSandboxDraft(sbLang, starter);
    setSbOutput(null);
    setSbError('');
  }

  function handleDownloadSandboxCode() {
    const blob = new Blob([sbCode], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileForLang(sbLang);
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleRunSandbox() {
    if (!sbCode.trim()) {
      setSbError('Write some code before running.');
      return;
    }
    setSbRunning(true);
    setSbError('');
    try {
      const res = await fn<SandboxRunResult>('run-code', {
        question_id: 'sandbox',
        lang: sbLang,
        code: sbCode,
        mode: 'run',
        context: 'sandbox',
        stdin: sbStdin,
      });
      setSbOutput(res);
    } catch (e) {
      setSbError(errorMessage(e));
    } finally {
      setSbRunning(false);
    }
  }

  const load = useCallback(async () => {
    setLoading(true);
    setErr('');
    try {
      if (setId) {
        const d = await rpc<PracticeSetDetail>('student_get_practice_set', { p_set_id: setId });
        setDetail(d);
      } else {
        setDetail(null);
        const rows = await rpc<PracticeSetSummary[]>('student_list_practice_sets');
        const safeRows = rows ?? [];
        setList(safeRows);
        const details = await Promise.all(
          safeRows.map((s) =>
            rpc<PracticeSetDetail>('student_get_practice_set', { p_set_id: s.id }).catch(() => null),
          ),
        );
        const byId: Record<string, PracticeSetDetail> = {};
        for (const d of details) {
          if (d) byId[d.id] = d;
        }
        setDetailsBySetId(byId);
      }
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [setId]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(t);
  }, [load]);

  useEffect(() => {
    if (!setId) return;
    void enterFullscreen();
    return () => {
      void exitFullscreen();
    };
  }, [setId]);

  const workbenchQuestions: WorkbenchQuestion[] = useMemo(
    () =>
      (detail?.questions ?? []).map((q) => ({
        question: {
          id: q.id,
          institution_id: '',
          course_id: detail?.course_id ?? '',
          kind: 'lab',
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
        visibleTests: (q.visible_tests ?? []).map((tc, i) => ({
          id: `${q.id}-v-${i}`,
          institution_id: '',
          question_id: q.id,
          hidden: false,
          ord: i + 1,
          input: tc.input,
          expected: tc.expected,
          marks: 0,
        })),
        hiddenCount: q.hidden_count ?? 0,
      })),
    [detail],
  );

  const initialDrafts = useMemo(() => {
    const m = new Map<string, string>();
    for (const [qid, ans] of Object.entries(detail?.answers ?? {})) {
      if (ans.code && ans.lang) {
        m.set(`${qid}:${ans.lang}`, ans.code);
      }
    }
    return m;
  }, [detail?.answers]);

  const emptySubmissions = useMemo(() => [], []);

  if (setId) {
    if (loading && !detail) {
      return (
        <StudentShell activeTab="practice">
          <Skeleton variant="card" rows={2} label="Loading practice set…" />
        </StudentShell>
      );
    }
    if (err || !detail) {
      return (
        <StudentShell activeTab="practice">
          <ErrorState message={err || 'Practice set not found.'} onRetry={() => void load()} />
        </StudentShell>
      );
    }
    const rawQ = Number(searchParams.get('q') ?? '0');
    const activeIdx =
      Number.isInteger(rawQ) && rawQ >= 0 && rawQ < workbenchQuestions.length ? rawQ : 0;

    return (
      <StudentShell activeTab="practice">
        <Workbench
          mode="lab"
          runContext="practice"
          paperId={detail.id}
          title={`Practice · ${detail.course_code} · ${detail.title}`}
          allowedLangs={detail.allowed_langs}
          questions={workbenchQuestions}
          activeIdx={activeIdx}
          onActiveIdxChange={(idx) => setSearchParams({ q: String(idx) }, { replace: true })}
          initialDrafts={initialDrafts}
          initialSubmissions={emptySubmissions}
          sessionEndsLabel={`Solved ${detail.solved_count}/${detail.questions.length} · Ungraded`}
          onSaveDraft={async (questionId, lang, code) => {
            await rpc('student_save_practice_draft', {
              p_set_id: detail.id,
              p_question_id: questionId,
              p_lang: lang,
              p_code: code,
            });
          }}
          onRunCompleted={load}
          exitLabel="Back to practice"
          onExit={() => {
            void exitFullscreen();
            navigate('/student/practice');
          }}
        />
      </StudentShell>
    );
  }

  return (
    <StudentShell activeTab="practice">
      <div className="st-stack-lg">
        <div>
          <div className="page-kicker">OPEN CODING WORKSPACE</div>
          <h1 className="page-title">Practice IDE</h1>
        </div>

        <Banner tone="info">
          Open coding IDE for free self-practice across C, C++, Java, Python, Rust, and Go — no assigned questions needed, and marks or attendance are never affected.
        </Banner>

        {/* Open Practice IDE (no questions required) */}
        <Card
          title={`Practice IDE · ${fileForLang(sbLang)}`}
          actions={
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                <span style={{ color: 'var(--muted)' }}>Language</span>
                <select
                  className="field field-sm"
                  aria-label="Practice IDE language"
                  value={sbLang}
                  onChange={(e) => handleSelectSandboxLang(e.target.value as SupportedLang)}
                >
                  {LANG_ORDER.map((l) => (
                    <option key={l} value={l}>
                      {LANG_LABELS[l]} ({fileForLang(l)})
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" className="btn field-sm" onClick={handleResetSandbox}>
                Reset
              </button>
              <button type="button" className="btn field-sm" onClick={handleDownloadSandboxCode}>
                Download
              </button>
              <button
                type="button"
                className="btn field-sm"
                onClick={() => setSbExpanded((v) => !v)}
              >
                {sbExpanded ? 'Compact' : 'Expand IDE'}
              </button>
              <button
                type="button"
                className="btn btn-primary field-sm"
                disabled={sbRunning}
                onClick={() => void handleRunSandbox()}
              >
                {sbRunning ? 'Running…' : 'Run code'}
              </button>
            </div>
          }
        >
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: sbExpanded ? '1fr' : 'repeat(auto-fit, minmax(300px, 1fr))',
              gap: 14,
              alignItems: 'stretch',
            }}
          >
            <div
              style={{
                height: sbExpanded ? 480 : 380,
                borderRadius: 8,
                overflow: 'hidden',
                border: '1px solid var(--border)',
                display: 'flex',
                flexDirection: 'column',
              }}
            >
              <Suspense fallback={<Loading label="Loading code editor…" />}>
                <LazyCodeEditor
                  lang={sbLang}
                  value={sbCode}
                  onChange={handleChangeSandboxCode}
                />
              </Suspense>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <label className="field-label" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span>Custom input (stdin)</span>
                <textarea
                  className="field mono"
                  rows={5}
                  style={{ height: 'auto', padding: 10, fontSize: 12.5, resize: 'vertical' }}
                  placeholder="Enter stdin values (optional)..."
                  value={sbStdin}
                  onChange={(e) => setSbStdin(e.target.value)}
                />
              </label>

              <div
                style={{
                  flex: 1,
                  minHeight: 170,
                  borderRadius: 8,
                  border: '1px solid var(--border)',
                  background: '#0B1120',
                  color: '#E2E8F0',
                  padding: 12,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
                  <strong style={{ color: '#F8FAFC' }}>Output</strong>
                  {sbOutput ? (
                    <span className="mono" style={{ fontSize: 11, color: sbOutput.compile_error ? '#FCA5A5' : '#86EFAC' }}>
                      {sbOutput.compile_error ? sbOutput.verdict : 'Executed'} · {sbOutput.runtime_ms} ms
                    </span>
                  ) : null}
                </div>
                {sbError ? (
                  <pre className="mono" style={{ margin: 0, whiteSpace: 'pre-wrap', fontSize: 12, color: '#FCA5A5' }}>
                    {sbError}
                  </pre>
                ) : sbOutput?.compile_error ? (
                  <pre className="mono" style={{ margin: 0, whiteSpace: 'pre-wrap', fontSize: 12, color: '#FCA5A5' }}>
                    {sbOutput.compile_error}
                  </pre>
                ) : sbOutput ? (
                  <pre className="mono" style={{ margin: 0, whiteSpace: 'pre-wrap', fontSize: 12, color: '#E2E8F0' }}>
                    {sbOutput.stdout || '(No output written to stdout)'}
                  </pre>
                ) : (
                  <div style={{ fontSize: 12, color: '#94A3B8' }}>
                    Write your program on the left, enter any stdin above, and click <strong>Run code</strong>.
                  </div>
                )}
              </div>
            </div>
          </div>
        </Card>

        {loading ? (
          <Skeleton variant="card" rows={2} label="Checking practice sets…" />
        ) : err ? (
          <ErrorState message={err} onRetry={() => void load()} />
        ) : list.length === 0 ? null : (
          <div className="st-stack-md">
            {list.map((s) => (
              <Card
                key={s.id}
                title={`${s.course_code} · ${s.title}`}
                actions={
                  <Chip tone={s.solved_count >= s.question_count && s.question_count > 0 ? 'good' : 'neutral'}>
                    Solved {s.solved_count}/{s.question_count}
                  </Chip>
                }
              >
                <div className="st-row-between st-row-wrap">
                  <div className="st-text-13" style={{ color: 'var(--muted)' }}>
                    {s.topic || s.course_title} · {s.co_code || 'CO1'} · Updated {formatDateTimeIst(s.updated_at)}
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary field-sm"
                    onClick={() => {
                      void enterFullscreen();
                      navigate(`/student/practice/${s.id}`);
                    }}
                  >
                    Open practice IDE
                  </button>
                </div>
              </Card>
            ))}

            {(() => {
              const pathNodes = list.flatMap((s) => {
                const det = detailsBySetId[s.id];
                return (det?.questions ?? []).map((q, qIdx) => {
                  const ans = det?.answers?.[q.id];
                  const solved = Boolean(ans?.solved);
                  const started = !solved && Boolean(ans?.code?.trim());
                  return {
                    key: `${s.id}:${q.id}`,
                    setId: s.id,
                    setTitle: s.title,
                    courseCode: s.course_code,
                    qIdx,
                    title: q.title,
                    difficulty: q.difficulty,
                    coCode: q.co_code || s.co_code || 'CO1',
                    solved,
                    started,
                  };
                });
              });
              if (pathNodes.length === 0) return null;
              const solvedTotal = pathNodes.filter((n) => n.solved).length;
              return (
                <Card
                  title="Learning path"
                  actions={
                    <Chip tone={solvedTotal === pathNodes.length ? 'good' : 'neutral'}>
                      {solvedTotal}/{pathNodes.length} solved
                    </Chip>
                  }
                >
                  <div className="lp-track">
                    {pathNodes.map((node, idx) => {
                      const prev = idx > 0 ? pathNodes[idx - 1] : null;
                      const prevSolved = Boolean(prev?.solved);
                      const connectorClass =
                        prevSolved && node.solved ? 'is-connected' : prevSolved ? 'is-active' : '';
                      return (
                        <div key={node.key} className="lp-step">
                          {idx > 0 ? (
                            <div className={`lp-connector ${connectorClass}`} aria-hidden="true" />
                          ) : null}
                          <button
                            type="button"
                            className={`lp-tile ${idx % 2 === 0 ? 'lp-tile--left' : 'lp-tile--right'} ${node.solved ? 'is-solved' : node.started ? 'is-started' : ''}`}
                            style={{ animationDelay: `${(idx % 4) * 0.55}s`, textAlign: 'left', cursor: 'pointer' }}
                            onClick={() => {
                              void enterFullscreen();
                              navigate(`/student/practice/${node.setId}?q=${node.qIdx}`);
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                              <span className="lp-node mono">
                                {node.solved ? '✓' : idx + 1}
                              </span>
                              <div style={{ minWidth: 0 }}>
                                <div style={{ fontWeight: 600, fontSize: 13.5 }}>{node.title}</div>
                                <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                                  {node.courseCode} · {node.setTitle} · {node.difficulty} · {node.coCode}
                                </div>
                              </div>
                            </div>
                            <span
                              className="mono"
                              style={{
                                fontSize: 12,
                                fontWeight: 600,
                                flexShrink: 0,
                                color: node.solved ? '#137333' : node.started ? '#9A3412' : 'var(--ink)',
                              }}
                            >
                              {node.solved ? 'Solved' : node.started ? 'In progress' : 'Solve →'}
                            </span>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </Card>
              );
            })()}
          </div>
        )}
      </div>
    </StudentShell>
  );
}
