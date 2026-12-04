import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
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
  const navigate = useNavigate();
  const [list, setList] = useState<PracticeSetSummary[]>([]);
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
        setList(rows ?? []);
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
    return (
      <StudentShell activeTab="practice">
        <Workbench
          mode="lab"
          runContext="practice"
          paperId={detail.id}
          title={`Practice · ${detail.course_code} · ${detail.title}`}
          allowedLangs={detail.allowed_langs}
          questions={workbenchQuestions}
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
          </div>
        )}
      </div>
    </StudentShell>
  );
}
