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
        institution_id: course.institution_id,
        created_by: userRes.user?.id,
        title: title.trim(),
        kind,
        instructions: instructions.trim(),
        due_at: dueAt ? new Date(dueAt).toISOString() : null,
        graded,
        co_code: graded ? coCode || outcomes[0]?.code || 'CO1' : '',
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
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
        <Seg
          label="Evaluation mode"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'portal', label: `Online Evaluation Portal (${assignments.length})` },
            { value: 'create', label: '+ Create Assignment / Assessment' },
          ]}
        />
      </div>

      <Kpis
        items={[
          { label: 'Total tasks', value: assignments.length },
          { label: 'Submissions', value: submissions.length },
          { label: 'Evaluated', value: submissions.filter((s) => s.evaluated_at != null).length },
        ]}
      />

      {tab === 'create' && (
        <Card title="Create PDF assignment or assessment">
          <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--muted)' }}>
            Students submit a PDF. Mark as Graded + select a CO to include scores in CO attainment reports.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 12 }}>
            <div>
              <label className="field-label">Type</label>
              <select
                className="field"
                value={kind}
                onChange={(e) => setKind(e.target.value as 'assignment' | 'assessment')}
              >
                <option value="assignment">Assignment</option>
                <option value="assessment">Assessment</option>
              </select>
            </div>
            <div>
              <label className="field-label">Title</label>
              <input
                className="field"
                placeholder="e.g. Unit 2 Case Study Submission"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>
            <div>
              <label className="field-label">Due date & time</label>
              <input
                type="datetime-local"
                className="field"
                value={dueAt}
                onChange={(e) => setDueAt(e.target.value)}
              />
            </div>
          </div>

          <div style={{ marginTop: 12 }}>
            <label className="field-label">Instructions</label>
            <textarea
              rows={2}
              className="field"
              placeholder="Explain what students should include in their PDF submission…"
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
            />
          </div>

          <div style={{ marginTop: 12, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 16 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 500 }}>
              <input type="checkbox" checked={graded} onChange={(e) => setGraded(e.target.checked)} />
              Graded (include in faculty file & CO attainment)
            </label>
            {graded && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 12, color: 'var(--muted)' }}>Mapped CO:</span>
                <select
                  className="field field-sm"
                  style={{ width: 110 }}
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

          <div
            style={{
              marginTop: 14,
              padding: 14,
              borderRadius: 10,
              border: '1px solid var(--line)',
              background: 'var(--surface-2, #f8fafc)',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span className="mono" style={{ fontSize: 12, fontWeight: 600 }}>
                EVALUATION QUESTIONS (TOTAL: {totalFormMarks} MARKS)
              </span>
              <button
                type="button"
                className="btn btn-ghost field-sm"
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
              <div
                key={q.id}
                style={{ display: 'grid', gridTemplateColumns: '1fr 110px auto', gap: 8, alignItems: 'center' }}
              >
                <input
                  className="field field-sm"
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
                  className="field field-sm"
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
                    className="btn btn-ghost field-sm"
                    style={{ color: 'var(--bad)' }}
                    onClick={() => setQuestions(questions.filter((_, i) => i !== idx))}
                  >
                    Remove
                  </button>
                )}
              </div>
            ))}
          </div>

          <div style={{ marginTop: 14, display: 'flex', justifyContent: 'flex-end' }}>
            <button type="button" className="btn btn-primary" disabled={creating} onClick={handleCreate}>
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
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 14 }}>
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
                  style={{
                    padding: 16,
                    borderRadius: 12,
                    border: '1px solid var(--line)',
                    background: 'var(--surface)',
                    textAlign: 'left',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <Chip tone={a.kind === 'assessment' ? 'warn' : 'neutral'}>{a.kind}</Chip>
                    {a.graded ? (
                      <Chip tone="good">Graded · {a.co_code ?? 'CO1'}</Chip>
                    ) : (
                      <Chip tone="neutral">Ungraded</Chip>
                    )}
                  </div>
                  <strong style={{ fontSize: 15 }}>{a.title}</strong>
                  <span className="mono" style={{ fontSize: 12, color: 'var(--muted)' }}>
                    {a.questions.length} questions · {a.total_marks} marks
                  </span>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      borderTop: '1px solid var(--line)',
                      paddingTop: 10,
                      fontSize: 12,
                      color: 'var(--muted)',
                    }}
                  >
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
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
            <div>
              <button
                type="button"
                className="btn btn-ghost field-sm"
                onClick={() => setSelectedAssignmentId('')}
              >
                ← Back to all assessment tiles
              </button>
              <h3 style={{ margin: '6px 0 0', fontSize: 16 }}>{activeAssignment.title}</h3>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              {activeAssignment.graded && <Chip tone="good">Graded ({activeAssignment.co_code})</Chip>}
              <Chip tone="neutral">{activeAssignment.total_marks} marks</Chip>
            </div>
          </div>

          {assignmentSubs.length === 0 ? (
            <Empty title="No submissions yet" body="Students have not uploaded any PDFs for this assignment yet." />
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(240px, 280px) 1fr', gap: 14, alignItems: 'start' }}>
              <Card title={`Submissions (${assignmentSubs.length})`}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {assignmentSubs.map((s) => {
                    const prof = profileMap.get(s.student_id);
                    const selected = activeSub?.id === s.id;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => setSelectedSubId(s.id)}
                        style={{
                          width: '100%',
                          padding: 10,
                          borderRadius: 8,
                          textAlign: 'left',
                          cursor: 'pointer',
                          border: selected ? '1.5px solid var(--accent)' : '1px solid var(--line)',
                          background: selected ? 'var(--surface-2, #f1f5f9)' : 'var(--surface)',
                        }}
                      >
                        <div style={{ fontSize: 13, fontWeight: 600 }}>
                          {prof?.full_name ?? 'Student'} {prof?.roll_no ? `(${prof.roll_no})` : ''}
                        </div>
                        <div className="mono" style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>
                          {s.file_name}
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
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
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 14 }}>
                  <Card
                    title={activeSub.file_name}
                    actions={<span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>Submitted {formatDateTimeIst(activeSub.submitted_at)}</span>}
                  >
                    {pdfUrl ? (
                      <iframe
                        title={activeSub.file_name}
                        src={pdfUrl}
                        style={{ width: '100%', height: 560, borderRadius: 8, border: '1px solid var(--line)', background: '#fff' }}
                      />
                    ) : (
                      <div style={{ padding: 40, textAlign: 'center', color: 'var(--muted)' }}>
                        Loading PDF preview…
                      </div>
                    )}
                  </Card>

                  <Card title="Online Evaluation & AI/Plag Check">
                    <div
                      style={{
                        marginBottom: 14,
                        padding: 12,
                        borderRadius: 8,
                        border: '1px solid var(--line)',
                        background: 'var(--surface-2, #f8fafc)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 10,
                      }}
                    >
                      <div>
                        <strong style={{ fontSize: 13 }}>Originality & AI Check</strong>
                        <div className="mono" style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>
                          {activeSub.ai_score != null
                            ? `AI Likelihood: ${activeSub.ai_score}% · Peer Similarity: ${activeSub.plag_score ?? 0}%`
                            : 'Not checked yet'}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-assist field-sm"
                        disabled={checkingPlag}
                        onClick={handleAiPlagCheck}
                      >
                        {checkingPlag ? 'Checking…' : 'Run AI & Plag Check'}
                      </button>
                    </div>

                    {typeof activeSub.plag_report?.summary === 'string' && (
                      <div
                        style={{
                          marginBottom: 12,
                          padding: 10,
                          borderRadius: 8,
                          border: '1px solid var(--line)',
                          fontSize: 12,
                        }}
                      >
                        {activeSub.plag_report.summary}
                      </div>
                    )}

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      {activeAssignment.questions.map((q) => (
                        <div
                          key={q.id}
                          style={{ padding: 10, borderRadius: 8, border: '1px solid var(--line)' }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, fontWeight: 500 }}>
                            <span>{q.prompt}</span>
                            <span className="mono" style={{ color: 'var(--muted)' }}>Max {q.max_marks}</span>
                          </div>
                          <input
                            type="number"
                            min={0}
                            max={q.max_marks}
                            step="0.5"
                            className="field field-sm"
                            style={{ width: 120, marginTop: 6 }}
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
                        <label className="field-label">Evaluator feedback</label>
                        <textarea
                          rows={3}
                          className="field"
                          value={feedback}
                          onChange={(e) => setFeedback(e.target.value)}
                        />
                      </div>

                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 6 }}>
                        <strong className="mono">
                          Total:{' '}
                          {activeAssignment.questions.reduce(
                            (sum, q) => sum + Math.max(0, Math.min(q.max_marks, Number(qMarks[q.id] ?? 0))),
                            0,
                          )}{' '}
                          / {activeAssignment.total_marks}
                        </strong>
                        <button
                          type="button"
                          className="btn btn-primary"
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
