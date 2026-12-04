import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Banner, Card, Chip, Empty, ErrorState, Skeleton } from '../../../components/ui';
import { Workbench, type WorkbenchQuestion } from '../../../components/Workbench';
import { errorMessage } from '../../../lib/errors';
import { formatDateTimeIst } from '../../../lib/format';
import { enterFullscreen, exitFullscreen } from '../../../lib/fullscreen';
import type { SupportedLang } from '../../../lib/logic/starters';
import { rpc } from '../../../lib/supabase';
import { StudentShell } from './StudentShell';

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
          <div className="page-kicker">SELF PRACTICE</div>
          <h1 className="page-title">Practice</h1>
        </div>

        <Banner tone="info">
          Practice sets are unproctored and ungraded. Solve anytime to sharpen your coding skills — marks and attendance are not affected.
        </Banner>

        {loading ? (
          <Skeleton variant="card" rows={3} label="Loading practice sets…" />
        ) : err ? (
          <ErrorState message={err} onRetry={() => void load()} />
        ) : list.length === 0 ? (
          <Card title="Practice sets">
            <Empty title="No practice sets published yet" body="Your faculty has not published any practice sets for your courses yet." />
          </Card>
        ) : (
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
