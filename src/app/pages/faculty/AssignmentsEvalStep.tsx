import { useEffect, useMemo, useState } from 'react';
import { Banner, Card, Chip, Empty, Kpis, Loading, Seg } from '../../../components/ui';
import { errorMessage } from '../../../lib/errors';
import { formatDateTimeIst } from '../../../lib/format';
import { useLoad } from '../../../lib/hooks';
import { fn, supabase } from '../../../lib/supabase';
import type {
  Course,
  CourseOutcome,
  PdfAssignment,
  PdfAssignmentQuestion,
  PdfAssignmentSubmission,
  Profile,
} from '../../../lib/types';

export function AssignmentsEvalStep({
  course,
  outcomes,
  studentProfiles,
  onNotify,
}: {
  course: Course;
  outcomes: CourseOutcome[];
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
  const { data, loading, error, reload } = useLoad(async () => {
    const [{ data: assigns, error: aErr }, { data: subs, error: sErr }] = await Promise.all([
      supabase
        .from('pdf_assignments')
        .select('*')
        .eq('course_id', course.id)
        .order('created_at', { ascending: false }),
      supabase
        .from('pdf_assignment_submissions')
        .select('*')
        .eq('course_id', course.id)
        .order('submitted_at', { ascending: false }),
    ]);
    if (aErr) throw aErr;
    if (sErr) throw sErr;
    return {
      assignments: (assigns ?? []) as PdfAssignment[],
      submissions: (subs ?? []) as PdfAssignmentSubmission[],
    };
  }, [course.id]);

  const [tab, setTab] = useState<'portal' | 'create'>('portal');
  const [selectedAssignmentId, setSelectedAssignmentId] = useState<string>('');
  const [selectedSubId, setSelectedSubId] = useState<string>('');
  const [pdfUrl, setPdfUrl] = useState<string>('');

  // Create form
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<'assignment' | 'assessment'>('assignment');
  const [instructions, setInstructions] = useState('');
  const [dueAt, setDueAt] = useState('');
  const [graded, setGraded] = useState(true);
  const [coCode, setCoCode] = useState(outcomes[0]?.code ?? 'CO1');
  const [questions, setQuestions] = useState<PdfAssignmentQuestion[]>([
    { id: 'q1', prompt: 'Question 1', max_marks: 10 },
  ]);
  const [creating, setCreating] = useState(false);

  // Evaluation state
  const [qMarks, setQMarks] = useState<Record<string, number>>({});
  const [feedback, setFeedback] = useState('');
  const [savingEval, setSavingEval] = useState(false);
  const [checkingPlag, setCheckingPlag] = useState(false);

  const assignments = useMemo(() => data?.assignments ?? [], [data?.assignments]);
  const submissions = useMemo(() => data?.submissions ?? [], [data?.submissions]);

  const activeAssignment = useMemo(
    () => assignments.find((a) => a.id === selectedAssignmentId) ?? null,
    [assignments, selectedAssignmentId],
  );

  const assignmentSubs = useMemo(
    () => (activeAssignment ? submissions.filter((s) => s.assignment_id === activeAssignment.id) : []),
    [activeAssignment, submissions],
  );

  const activeSub = useMemo(
    () => assignmentSubs.find((s) => s.id === selectedSubId) ?? assignmentSubs[0] ?? null,
    [assignmentSubs, selectedSubId],
  );

  useEffect(() => {
    let cancelled = false;
    if (!activeSub) {
      Promise.resolve().then(() => {
        if (!cancelled) setPdfUrl('');
      });
      return () => {
        cancelled = true;
      };
    }
    supabase.storage
      .from('class-files')
      .createSignedUrl(activeSub.storage_path, 3600)
      .then(({ data: signed }) => {
        if (!cancelled) {
          setQMarks(activeSub.question_marks ?? {});
          setFeedback(activeSub.feedback ?? '');
          setPdfUrl(signed?.signedUrl ?? '');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeSub]);

  const totalFormMarks = questions.reduce((acc, q) => acc + (Number(q.max_marks) || 0), 0);

  const handleCreate = async () => {
    if (!title.trim()) {
      onNotify('Enter an assignment/assessment title.', false);
      return;
    }
    const cleanQs = questions.filter((q) => q.prompt.trim() && q.max_marks > 0);
    if (cleanQs.length === 0) {
      onNotify('Add at least 1 question with marks > 0.', false);
      return;
    }
    setCreating(true);
    try {
      const { data: userRes } = await supabase.auth.getUser();
      const { error: insErr } = await supabase.from('pdf_assignments').insert({
        course_id: course.id,
        created_by: userRes.user?.id,
        title: title.trim(),
        kind,
        instructions: instructions.trim(),
        due_at: dueAt ? new Date(dueAt).toISOString() : null,
        graded,
        co_code: graded ? coCode || outcomes[0]?.code || 'CO1' : null,
        questions: cleanQs,
        total_marks: cleanQs.reduce((s, q) => s + Number(q.max_marks), 0),
        active: true,
      });
      if (insErr) throw insErr;
      setTitle('');
      setInstructions('');
      setTab('portal');
      onNotify('Assignment / assessment created.', true);
      reload();
    } catch (e) {
      onNotify(errorMessage(e), false);
    } finally {
      setCreating(false);
    }
  };

  const handleSaveEvaluation = async () => {
    if (!activeAssignment || !activeSub) return;
    const awarded = activeAssignment.questions.reduce(
      (sum, q) => sum + Math.max(0, Math.min(q.max_marks, Number(qMarks[q.id] ?? 0))),
      0,
    );
    setSavingEval(true);
    try {
      const { data: userRes } = await supabase.auth.getUser();
      const { error: upErr } = await supabase
        .from('pdf_assignment_submissions')
        .update({
          question_marks: qMarks,
          total_awarded: awarded,
          feedback: feedback.trim(),
          evaluated_at: new Date().toISOString(),
          evaluated_by: userRes.user?.id,
        })
        .eq('id', activeSub.id);
      if (upErr) throw upErr;
      onNotify(`Saved evaluation (${awarded}/${activeAssignment.total_marks}).`, true);
      reload();
    } catch (e) {
      onNotify(errorMessage(e), false);
    } finally {
      setSavingEval(false);
    }
  };

  const handleAiPlagCheck = async () => {
    if (!activeAssignment || !activeSub) return;
    setCheckingPlag(true);
    try {
      const res = await fn<{ ai_score: number; plag_score: number }>('ai-generate', {
        kind: 'ai_plag_check',
        course_id: course.id,
        assignment_id: activeAssignment.id,
        submission_id: activeSub.id,
      });
      onNotify(`Check complete: AI ${res.ai_score}% · Plagiarism ${res.plag_score}%.`, true);
      reload();
    } catch (e) {
      onNotify(errorMessage(e), false);
    } finally {
      setCheckingPlag(false);
    }
  };

  if (loading && !data) return <Loading label="Loading assignments & evaluation portal…" />;
  if (error) return <Banner tone="err">{errorMessage(error)}</Banner>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Seg
          label="Evaluation mode"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'portal', label: `Online Evaluation Portal (${assignments.length})` },
            { value: 'create', label: '+ Create Assignment / Assessment' },
          ]}
        />
        <Kpis
          items={[
            { label: 'Total tasks', value: assignments.length },
            { label: 'Submissions', value: submissions.length },
            { label: 'Evaluated', value: submissions.filter((s) => s.evaluated_at != null).length },
          ]}
        />
      </div>

      {tab === 'create' && (
        <Card title="Create PDF assignment or assessment">
          <p className="mb-3 text-xs text-ink-3">
            Students submit a PDF. Mark as Graded + select a CO to include scores in CO attainment reports.
          </p>
          <div className="grid gap-3 md:grid-cols-3">
            <div>
              <label className="text-xs font-medium text-ink-2">Type</label>
              <select
                className="mt-1 w-full rounded-md border border-line bg-surface px-3 py-2 text-sm"
                value={kind}
                onChange={(e) => setKind(e.target.value as 'assignment' | 'assessment')}
              >
                <option value="assignment">Assignment</option>
                <option value="assessment">Assessment</option>
              </select>
            </div>
            <div>
              <label className="text-xs font-medium text-ink-2">Title</label>
              <input
                className="mt-1 w-full rounded-md border border-line bg-surface px-3 py-2 text-sm"
                placeholder="e.g. Unit 2 Case Study Submission"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>
            <div>
              <label className="text-xs font-medium text-ink-2">Due date & time</label>
              <input
                type="datetime-local"
                className="mt-1 w-full rounded-md border border-line bg-surface px-3 py-2 text-sm"
                value={dueAt}
                onChange={(e) => setDueAt(e.target.value)}
              />
            </div>
          </div>

          <div className="mt-3">
            <label className="text-xs font-medium text-ink-2">Instructions</label>
            <textarea
              rows={2}
              className="mt-1 w-full rounded-md border border-line bg-surface px-3 py-2 text-sm"
              placeholder="Explain what students should include in their PDF submission…"
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
            />
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2 text-sm font-medium">
              <input type="checkbox" checked={graded} onChange={(e) => setGraded(e.target.checked)} />
              Graded (include in faculty file & CO attainment)
            </label>
            {graded && (
              <div className="flex items-center gap-2">
                <span className="text-xs text-ink-2">Mapped CO:</span>
                <select
                  className="rounded border border-line bg-surface px-2.5 py-1 text-sm"
                  value={coCode}
                  onChange={(e) => setCoCode(e.target.value)}
                >
                  {(outcomes.length > 0 ? outcomes : [{ code: 'CO1' }, { code: 'CO2' }, { code: 'CO3' }]).map((o) => (
                    <option key={o.code} value={o.code}>
                      {o.code}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <div className="mt-4 space-y-2 rounded-lg border border-line bg-surface-2 p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wide text-ink-2">
                Evaluation Questions (Total: {totalFormMarks} marks)
              </span>
              <button
                type="button"
                className="btn-ghost text-xs"
                onClick={() =>
                  setQuestions([
                    ...questions,
                    { id: `q${questions.length + 1}`, prompt: `Question ${questions.length + 1}`, max_marks: 10 },
                  ])
                }
              >
                + Add Question
              </button>
            </div>
            {questions.map((q, idx) => (
              <div key={q.id} className="grid gap-2 md:grid-cols-[1fr_110px_auto]">
                <input
                  className="rounded border border-line bg-surface px-2.5 py-1.5 text-sm"
                  placeholder="Question / Rubric criteria"
                  value={q.prompt}
                  onChange={(e) => {
                    const next = [...questions];
                    next[idx] = { ...q, prompt: e.target.value };
                    setQuestions(next);
                  }}
                />
                <input
                  type="number"
                  min={1}
                  max={100}
                  className="rounded border border-line bg-surface px-2.5 py-1.5 text-sm"
                  value={q.max_marks}
                  onChange={(e) => {
                    const next = [...questions];
                    next[idx] = { ...q, max_marks: Math.max(1, Number(e.target.value) || 1) };
                    setQuestions(next);
                  }}
                />
                {questions.length > 1 && (
                  <button
                    type="button"
                    className="btn-ghost text-xs text-danger"
                    onClick={() => setQuestions(questions.filter((_, i) => i !== idx))}
                  >
                    Remove
                  </button>
                )}
              </div>
            ))}
          </div>

          <div className="mt-4 flex justify-end">
            <button type="button" className="btn-primary px-4 py-2 text-sm" disabled={creating} onClick={handleCreate}>
              {creating ? 'Creating…' : 'Publish Assignment'}
            </button>
          </div>
        </Card>
      )}

      {tab === 'portal' && !activeAssignment && (
        assignments.length === 0 ? (
          <Empty
            title="No assignments or assessments yet"
            body="Create a PDF assignment or assessment to start collecting and evaluating submissions."
          />
        ) : (
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {assignments.map((a) => {
              const subs = submissions.filter((s) => s.assignment_id === a.id);
              const evalCount = subs.filter((s) => s.evaluated_at != null).length;
              return (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => {
                    setSelectedAssignmentId(a.id);
                    setSelectedSubId('');
                  }}
                  className="rounded-xl border border-line bg-surface p-4 text-left shadow-sm transition hover:border-accent"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Chip tone={a.kind === 'assessment' ? 'warn' : 'neutral'}>{a.kind}</Chip>
                    {a.graded ? (
                      <Chip tone="good">Graded · {a.co_code ?? 'CO1'}</Chip>
                    ) : (
                      <Chip tone="neutral">Ungraded</Chip>
                    )}
                  </div>
                  <div className="mt-3 text-base font-semibold text-ink">{a.title}</div>
                  <div className="mt-1 text-xs text-ink-3">
                    {a.questions.length} questions · {a.total_marks} marks
                  </div>
                  <div className="mt-3 flex items-center justify-between border-t border-line pt-2 text-xs text-ink-2">
                    <span>Submissions: {subs.length}</span>
                    <span>Evaluated: {evalCount}/{subs.length}</span>
                  </div>
                </button>
              );
            })}
          </div>
        )
      )}

      {tab === 'portal' && activeAssignment && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <button
                type="button"
                className="btn-ghost text-xs text-accent"
                onClick={() => setSelectedAssignmentId('')}
              >
                ← Back to all assessment tiles
              </button>
              <h3 className="mt-1 text-base font-semibold text-ink">{activeAssignment.title}</h3>
            </div>
            <div className="flex items-center gap-2">
              {activeAssignment.graded && <Chip tone="good">Graded ({activeAssignment.co_code})</Chip>}
              <Chip tone="neutral">{activeAssignment.total_marks} marks</Chip>
            </div>
          </div>

          {assignmentSubs.length === 0 ? (
            <Empty title="No submissions yet" body="Students have not uploaded any PDFs for this assignment yet." />
          ) : (
            <div className="grid gap-4 lg:grid-cols-[280px_1fr]">
              <Card title={`Submissions (${assignmentSubs.length})`}>
                <div className="space-y-2">
                  {assignmentSubs.map((s) => {
                    const prof = profileMap.get(s.student_id);
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => setSelectedSubId(s.id)}
                        className={`w-full rounded-lg border p-2.5 text-left text-xs transition ${
                          activeSub?.id === s.id
                            ? 'border-accent bg-accent-soft/20'
                            : 'border-line bg-surface hover:bg-surface-2'
                        }`}
                      >
                        <div className="font-semibold text-ink">
                          {prof?.full_name ?? 'Student'} {prof?.roll_no ? `(${prof.roll_no})` : ''}
                        </div>
                        <div className="mt-0.5 truncate text-ink-3">{s.file_name}</div>
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {s.evaluated_at ? (
                            <Chip tone="good">
                              {s.total_awarded ?? 0}/{activeAssignment.total_marks}
                            </Chip>
                          ) : (
                            <Chip tone="warn">Pending</Chip>
                          )}
                          {s.ai_score != null && (
                            <Chip tone={s.ai_score >= 60 ? 'bad' : 'neutral'}>AI {s.ai_score}%</Chip>
                          )}
                          {s.plag_score != null && (
                            <Chip tone={s.plag_score >= 40 ? 'bad' : 'neutral'}>Plag {s.plag_score}%</Chip>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </Card>

              {activeSub && (
                <div className="grid gap-4 xl:grid-cols-[1.2fr_1fr]">
                  <Card
                    title={activeSub.file_name}
                    actions={<span className="text-xs text-ink-3">Submitted {formatDateTimeIst(activeSub.submitted_at)}</span>}
                  >
                    {pdfUrl ? (
                      <iframe
                        title={activeSub.file_name}
                        src={pdfUrl}
                        className="h-[560px] w-full rounded-md border border-line bg-white"
                      />
                    ) : (
                      <div className="py-12 text-center text-sm text-ink-3">Loading PDF preview…</div>
                    )}
                  </Card>

                  <Card title="Online Evaluation & AI/Plag Check">
                    <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface-2 p-3">
                      <div>
                        <div className="text-xs font-semibold text-ink">Originality & AI Check</div>
                        <div className="text-xs text-ink-3">
                          {activeSub.ai_score != null
                            ? `AI Likelihood: ${activeSub.ai_score}% · Peer Similarity: ${activeSub.plag_score ?? 0}%`
                            : 'Not checked yet'}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn-ghost border border-line px-3 py-1.5 text-xs"
                        disabled={checkingPlag}
                        onClick={handleAiPlagCheck}
                      >
                        {checkingPlag ? 'Checking…' : 'Run AI & Plag Check'}
                      </button>
                    </div>

                    {typeof activeSub.plag_report?.summary === 'string' && (
                      <div className="mb-3 rounded border border-line bg-surface p-2.5 text-xs text-ink-2">
                        {activeSub.plag_report.summary}
                      </div>
                    )}

                    <div className="space-y-3">
                      {activeAssignment.questions.map((q) => (
                        <div key={q.id} className="rounded-md border border-line bg-surface p-2.5">
                          <div className="flex items-center justify-between gap-2 text-xs font-medium text-ink">
                            <span>{q.prompt}</span>
                            <span className="text-ink-3">Max {q.max_marks}</span>
                          </div>
                          <input
                            type="number"
                            min={0}
                            max={q.max_marks}
                            step="0.5"
                            className="mt-1.5 w-28 rounded border border-line bg-surface px-2 py-1 text-sm"
                            value={qMarks[q.id] ?? 0}
                            onChange={(e) =>
                              setQMarks({
                                ...qMarks,
                                [q.id]: Math.max(0, Math.min(q.max_marks, Number(e.target.value) || 0)),
                              })
                            }
                          />
                        </div>
                      ))}

                      <div>
                        <label className="text-xs font-medium text-ink-2">Evaluator feedback</label>
                        <textarea
                          rows={3}
                          className="mt-1 w-full rounded border border-line bg-surface px-2.5 py-1.5 text-sm"
                          value={feedback}
                          onChange={(e) => setFeedback(e.target.value)}
                        />
                      </div>

                      <div className="flex items-center justify-between pt-2">
                        <span className="text-sm font-semibold">
                          Total:{' '}
                          {activeAssignment.questions.reduce(
                            (sum, q) => sum + Math.max(0, Math.min(q.max_marks, Number(qMarks[q.id] ?? 0))),
                            0,
                          )}{' '}
                          / {activeAssignment.total_marks}
                        </span>
                        <button
                          type="button"
                          className="btn-primary px-4 py-2 text-sm"
                          disabled={savingEval}
                          onClick={handleSaveEvaluation}
                        >
                          {savingEval ? 'Saving…' : 'Save Evaluation'}
                        </button>
                      </div>
                    </div>
                  </Card>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
