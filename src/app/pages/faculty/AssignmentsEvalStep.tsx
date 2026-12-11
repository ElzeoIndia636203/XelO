import { useMemo, useState } from 'react';
import { Banner, Chip, Empty } from '../../../components/ui';
import { PdfScriptEvaluatorModal } from '../../components/PdfScriptEvaluatorModal';
import { errorMessage } from '../../../lib/errors';
import { useLoad } from '../../../lib/hooks';
import {
  isAllowedQuestionDocument,
  sanitizeAssignmentQuestions,
} from '../../../lib/logic/assignments';
import { fn, supabase } from '../../../lib/supabase';
import type {
  Course,
  CourseOutcome,
  PdfAnnotationStroke,
  PdfAssignment,
  PdfAssignmentQuestion,
  PdfAssignmentSubmission,
  Profile,
} from '../../../lib/types';

function isMissingSchemaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return (
    msg.includes('does not exist') ||
    msg.includes('schema cache') ||
    msg.includes('Could not find the')
  );
}

export function AssignmentsEvalStep({
  course,
  outcomes,
  studentProfiles: propProfiles,
  onNotify,
}: {
  course: Course;
  outcomes: CourseOutcome[];
  studentProfiles?: Profile[];
  onNotify?: (msg: string, ok: boolean) => void;
}) {
  const [tab, setTab] = useState<'portal' | 'create'>('portal');
  const [kind, setKind] = useState<'assignment' | 'class_test'>('assignment');
  const [title, setTitle] = useState('');
  const [instructions, setInstructions] = useState('');
  const [dueAt, setDueAt] = useState('');
  const [allowLateSubmission, setAllowLateSubmission] = useState(true);
  const [graded, setGraded] = useState(true);
  const [coCode, setCoCode] = useState(outcomes[0]?.code ?? 'CO1');
  const [questions, setQuestions] = useState<PdfAssignmentQuestion[]>([
    { id: 'q1', prompt: '', max_marks: 10 },
  ]);
  const [questionPaperFile, setQuestionPaperFile] = useState<File | null>(null);
  const [aiDifficulty, setAiDifficulty] = useState<'easy' | 'medium' | 'hard'>('medium');
  const [aiCount, setAiCount] = useState(4);
  const [aiDrafting, setAiDrafting] = useState(false);

  const [selectedAssignId, setSelectedAssignId] = useState<string>('');
  const [evaluatorSubId, setEvaluatorSubId] = useState<string>('');
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [plagBusy, setPlagBusy] = useState(false);
  const [toggleBusyId, setToggleBusyId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const { data: assignments, reload: reloadAssigns } = useLoad(async () => {
    const { data, error } = await supabase
      .from('pdf_assignments')
      .select('*')
      .eq('course_id', course.id)
      .order('created_at', { ascending: false });
    if (error) throw error;
    return (data ?? []) as PdfAssignment[];
  }, [course.id]);

  const activeAssignId = selectedAssignId || assignments?.[0]?.id || '';
  const activeAssignment = (assignments ?? []).find((a) => a.id === activeAssignId) ?? null;

  const { data: submissions, reload: reloadSubs } = useLoad(async () => {
    if (!activeAssignId) return [] as PdfAssignmentSubmission[];
    const { data, error } = await supabase
      .from('pdf_assignment_submissions')
      .select('*')
      .eq('assignment_id', activeAssignId)
      .order('submitted_at', { ascending: false });
    if (error) throw error;
    return (data ?? []) as PdfAssignmentSubmission[];
  }, [activeAssignId]);

  const { data: fetchedProfiles } = useLoad(async () => {
    if (propProfiles && propProfiles.length > 0) return [] as Profile[];
    const { data } = await supabase
      .from('enrollments')
      .select('student_id, profiles(id, full_name, email, roll_no)')
      .eq('course_id', course.id);
    const out: Array<{ id: string; full_name: string; email: string; roll_no: string | null }> = [];
    for (const row of (data ?? []) as Array<{
      student_id: string;
      profiles:
        | { id: string; full_name: string; email: string; roll_no: string | null }
        | Array<{ id: string; full_name: string; email: string; roll_no: string | null }>
        | null;
    }>) {
      const p = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles;
      if (p) out.push(p);
    }
    return out as Profile[];
  }, [course.id, propProfiles?.length]);

  const studentProfileMap = useMemo(() => {
    const map = new Map<string, { full_name: string; email: string; roll_no: string }>();
    const list = propProfiles && propProfiles.length > 0 ? propProfiles : (fetchedProfiles ?? []);
    for (const p of list) {
      map.set(p.id, {
        full_name: p.full_name || 'Student',
        email: p.email || '',
        roll_no: p.roll_no ?? '',
      });
    }
    return map;
  }, [propProfiles, fetchedProfiles]);

  const { data: allSubsCount, reload: reloadAllSubs } = useLoad(async () => {
    const { data } = await supabase
      .from('pdf_assignment_submissions')
      .select('id, assignment_id, evaluated_at, is_late')
      .eq('course_id', course.id);
    return (data ?? []) as Array<{
      id: string;
      assignment_id: string;
      evaluated_at: string | null;
      is_late?: boolean;
    }>;
  }, [course.id]);

  const evaluatorSub = (submissions ?? []).find((s) => s.id === evaluatorSubId) ?? null;

  const notifyUser = (text: string, ok: boolean) => {
    if (ok) {
      setErr(null);
      setNote(text);
    } else {
      setNote(null);
      setErr(text);
    }
    onNotify?.(text, ok);
  };

  const handleOpenEvaluator = async (sub: PdfAssignmentSubmission) => {
    setEvaluatorSubId(sub.id);
    setPdfUrl(null);
    if (sub.storage_path) {
      const { data } = await supabase.storage
        .from('class-files')
        .createSignedUrl(sub.storage_path, 3600);
      setPdfUrl(data?.signedUrl ?? null);
    }
  };

  const handleOpenQuestionPaper = async (assign: PdfAssignment) => {
    if (!assign.question_file_path) return;
    const { data, error } = await supabase.storage
      .from('class-files')
      .createSignedUrl(assign.question_file_path, 3600);
    if (error || !data?.signedUrl) {
      notifyUser('Could not open uploaded question paper.', false);
      return;
    }
    window.open(data.signedUrl, '_blank', 'noopener,noreferrer');
  };

  const handleDraftWithAi = async () => {
    setErr(null);
    setNote(null);
    if (title.trim().length < 2) {
      notifyUser('Enter a title first so Assist can draft targeted questions.', false);
      return;
    }
    setAiDrafting(true);
    try {
      const res = await fn<{ questions: PdfAssignmentQuestion[] }>('ai-generate', {
        kind: 'assignment_questions',
        course_id: course.id,
        title: title.trim(),
        difficulty: aiDifficulty,
        task_kind: kind,
        graded,
        count: aiCount,
      });
      if (!res.questions || res.questions.length === 0) {
        throw new Error('empty_response');
      }
      setQuestions(res.questions);
      notifyUser(`Assist drafted ${res.questions.length} ${aiDifficulty} questions.`, true);
    } catch (e) {
      notifyUser(errorMessage(e), false);
    } finally {
      setAiDrafting(false);
    }
  };

  const handleCreate = async () => {
    setErr(null);
    setNote(null);
    if (!title.trim()) {
      notifyUser('Enter a title before publishing.', false);
      return;
    }

    if (questionPaperFile) {
      const check = isAllowedQuestionDocument(questionPaperFile);
      if (!check.ok) {
        notifyUser(check.error ?? 'Invalid question document.', false);
        return;
      }
    }

    const { questions: cleanedQs, totalMarks } = sanitizeAssignmentQuestions(questions, graded);
    if (cleanedQs.length === 0 && !questionPaperFile && !instructions.trim()) {
      notifyUser('Add at least one question, upload a PDF/Word question paper, or write instructions.', false);
      return;
    }
    if (graded && totalMarks <= 0) {
      notifyUser('Graded assignments and class tests must specify positive total marks on questions.', false);
      return;
    }

    setBusy(true);
    try {
      const { data: userData } = await supabase.auth.getUser();
      const uid = userData.user?.id ?? '';

      let qFilePath = '';
      let qFileName = '';
      if (questionPaperFile) {
        const cleanName = questionPaperFile.name.replace(/[^a-zA-Z0-9._-]/g, '_');
        const path = `${course.id}/question-papers/${Date.now()}_${cleanName}`;
        const { error: upErr } = await supabase.storage
          .from('class-files')
          .upload(path, questionPaperFile, { upsert: true });
        if (upErr) throw upErr;
        qFilePath = path;
        qFileName = questionPaperFile.name;
      }

      const fullPayload = {
        course_id: course.id,
        institution_id: course.institution_id,
        created_by: uid,
        title: title.trim(),
        kind,
        instructions: instructions.trim(),
        due_at: dueAt ? new Date(dueAt).toISOString() : null,
        allow_late_submission: allowLateSubmission,
        question_file_path: qFilePath,
        question_file_name: qFileName,
        class_test_active: false,
        scores_released: true,
        graded,
        co_code: graded ? coCode : '',
        questions: cleanedQs,
        total_marks: graded ? totalMarks : 0,
        active: true,
      };

      const { data: inserted, error: insErr } = await supabase
        .from('pdf_assignments')
        .insert(fullPayload)
        .select('id')
        .single();

      if (insErr) {
        if (!isMissingSchemaError(insErr)) throw insErr;
        const legacyKind = kind === 'class_test' ? 'assessment' : kind;
        const { data: legacyIns, error: legErr } = await supabase
          .from('pdf_assignments')
          .insert({
            course_id: course.id,
            institution_id: course.institution_id,
            created_by: uid,
            title: title.trim(),
            kind: legacyKind,
            instructions: instructions.trim(),
            due_at: dueAt ? new Date(dueAt).toISOString() : null,
            graded,
            co_code: graded ? coCode : '',
            questions: cleanedQs,
            total_marks: graded ? totalMarks : 0,
            active: true,
          })
          .select('id')
          .single();
        if (legErr) throw legErr;
        if (legacyIns?.id) setSelectedAssignId(legacyIns.id as string);
      } else if (inserted?.id) {
        setSelectedAssignId(inserted.id as string);
      }

      setTitle('');
      setInstructions('');
      setDueAt('');
      setQuestionPaperFile(null);
      setQuestions([{ id: 'q1', prompt: '', max_marks: graded ? 10 : 0 }]);
      notifyUser(
        kind === 'class_test'
          ? 'Class Test created. Click "Activate Class Test" when ready in class so students can upload PDF scripts.'
          : 'Assignment published to classroom.',
        true,
      );
      setTab('portal');
      await reloadAssigns();
    } catch (e) {
      notifyUser(errorMessage(e), false);
    } finally {
      setBusy(false);
    }
  };

  const handleToggleClassTest = async (assign: PdfAssignment, nextActive: boolean) => {
    setErr(null);
    setNote(null);
    setToggleBusyId(assign.id);
    try {
      const { error: rpcErr } = await supabase.rpc('toggle_class_test_active', {
        p_assignment_id: assign.id,
        p_active: nextActive,
      });
      if (rpcErr) {
        if (!isMissingSchemaError(rpcErr)) throw rpcErr;
        const { error: updErr } = await supabase
          .from('pdf_assignments')
          .update({ class_test_active: nextActive })
          .eq('id', assign.id);
        if (updErr) throw updErr;
      }
      notifyUser(
        nextActive
          ? 'Class Test activated — students in this class can now submit their PDF.'
          : 'Class Test submission window closed.',
        true,
      );
      await reloadAssigns();
    } catch (e) {
      notifyUser(errorMessage(e), false);
    } finally {
      setToggleBusyId(null);
    }
  };

  const handleSaveEvaluation = async (payload: {
    questionMarks: Record<string, number>;
    totalAwarded: number;
    feedback: string;
    annotations: PdfAnnotationStroke[];
  }) => {
    if (!evaluatorSub || !activeAssignment) return;
    setErr(null);
    setNote(null);
    try {
      const { error: rpcErr } = await supabase.rpc('save_online_evaluation', {
        p_submission_id: evaluatorSub.id,
        p_question_marks: payload.questionMarks,
        p_total_awarded: payload.totalAwarded,
        p_feedback: payload.feedback,
        p_annotations: payload.annotations,
      });
      if (rpcErr) {
        if (!isMissingSchemaError(rpcErr)) throw rpcErr;
        const { data: userData } = await supabase.auth.getUser();
        const { error: updErr } = await supabase
          .from('pdf_assignment_submissions')
          .update({
            question_marks: payload.questionMarks,
            total_awarded: activeAssignment.graded ? payload.totalAwarded : 0,
            feedback: payload.feedback,
            evaluated_at: new Date().toISOString(),
            evaluated_by: userData.user?.id ?? null,
          })
          .eq('id', evaluatorSub.id);
        if (updErr) throw updErr;
      }
      notifyUser('Evaluation submitted and scores released to the student.', true);
      await Promise.all([reloadSubs(), reloadAllSubs()]);
      setEvaluatorSubId('');
    } catch (e) {
      notifyUser(errorMessage(e), false);
    }
  };

  const handleAiPlagCheck = async () => {
    if (!evaluatorSub || !activeAssignment) return;
    setPlagBusy(true);
    setErr(null);
    try {
      await fn('ai-generate', {
        kind: 'ai_plag_check',
        course_id: course.id,
        assignment_id: activeAssignment.id,
        submission_id: evaluatorSub.id,
      });
      await reloadSubs();
      notifyUser('AI & Plagiarism scan completed.', true);
    } catch (e) {
      notifyUser(errorMessage(e), false);
    } finally {
      setPlagBusy(false);
    }
  };

  const liveDraftTotalMarks = questions.reduce(
    (sum, q) => sum + (Number.isFinite(Number(q.max_marks)) ? Math.max(0, Number(q.max_marks)) : 0),
    0,
  );
  const totalSubmissionsCount = (allSubsCount ?? []).length;
  const evaluatedSubmissionsCount = (allSubsCount ?? []).filter((s) => Boolean(s.evaluated_at)).length;

  return (
    <div className="stack">
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <button
          type="button"
          className={`btn field-sm ${tab === 'portal' ? 'btn-primary' : ''}`}
          onClick={() => setTab('portal')}
        >
          Online Evaluation Portal ({(assignments ?? []).length})
        </button>
        <button
          type="button"
          className={`btn field-sm ${tab === 'create' ? 'btn-primary' : ''}`}
          onClick={() => setTab('create')}
        >
          + Create Assignment / Class Test
        </button>
      </div>

      {err ? <Banner tone="err">{err}</Banner> : null}
      {note ? <Banner tone="ok">{note}</Banner> : null}

      <div className="kpis" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
        <div className="kpi">
          <div className="kpi-label">Total tasks</div>
          <div className="kpi-value">{(assignments ?? []).length}</div>
        </div>
        <div className="kpi">
          <div className="kpi-label">Submissions</div>
          <div className="kpi-value">{totalSubmissionsCount}</div>
        </div>
        <div className="kpi">
          <div className="kpi-label">Evaluated</div>
          <div className="kpi-value">{evaluatedSubmissionsCount}</div>
        </div>
      </div>

      {tab === 'create' ? (
        <div className="card">
          <div className="card-head">
            <h2 className="card-title">Create Assignment or Class Test</h2>
          </div>
          <div className="card-body">
            <p className="muted" style={{ marginTop: 0 }}>
              Students submit PDF scripts. Graded tasks include marks &amp; CO mapping in the faculty
              course file. Class Tests open for in-class submission only when you activate them.
            </p>

            <div className="assign-form-top-grid">
              <div>
                <label className="label" htmlFor="assign-kind">
                  Type
                </label>
                <select
                  id="assign-kind"
                  className="input"
                  value={kind}
                  onChange={(e) => setKind(e.target.value as 'assignment' | 'class_test')}
                >
                  <option value="assignment">Assignment</option>
                  <option value="class_test">Class Test</option>
                </select>
              </div>
              <div>
                <label className="label" htmlFor="assign-title">
                  Title
                </label>
                <input
                  id="assign-title"
                  className="input"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Unit 2 Case Study Submission or Class Test 1"
                />
              </div>
              <div>
                <label className="label" htmlFor="assign-due">
                  Due date &amp; time
                </label>
                <input
                  id="assign-due"
                  type="datetime-local"
                  className="input"
                  value={dueAt}
                  onChange={(e) => setDueAt(e.target.value)}
                />
              </div>
            </div>

            <div style={{ marginTop: 14 }}>
              <label className="label" htmlFor="assign-inst">
                Instructions
              </label>
              <textarea
                id="assign-inst"
                className="input"
                rows={4}
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                placeholder="Write clear problem guidelines, formatting expectations, and submission notes for students…"
              />
            </div>

            <div className="assign-form-policy-grid">
              <div
                style={{
                  padding: 12,
                  border: '1px solid var(--line)',
                  borderRadius: 10,
                }}
              >
                <label className="label" htmlFor="assign-late-policy">
                  After due date passed
                </label>
                <select
                  id="assign-late-policy"
                  className="input field-sm"
                  value={allowLateSubmission ? 'accept' : 'close'}
                  onChange={(e) => setAllowLateSubmission(e.target.value === 'accept')}
                >
                  <option value="accept">Accept late submissions (flag as Late + timestamp)</option>
                  <option value="close">Close submissions strictly at due date</option>
                </select>
              </div>

              <div
                style={{
                  padding: 12,
                  border: '1px solid var(--line)',
                  borderRadius: 10,
                }}
              >
                <label className="label" htmlFor="assign-doc-upload">
                  Upload Question Paper (PDF or Word, optional)
                </label>
                <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <input
                    id="assign-doc-upload"
                    type="file"
                    accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                    onChange={(e) => setQuestionPaperFile(e.target.files?.[0] ?? null)}
                    style={{ fontSize: 12, maxWidth: '100%' }}
                  />
                  {questionPaperFile ? (
                    <button
                      type="button"
                      className="btn field-sm"
                      onClick={() => setQuestionPaperFile(null)}
                    >
                      Remove
                    </button>
                  ) : null}
                </div>
              </div>
            </div>

            <div className="row" style={{ marginTop: 14, gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
              <label className="row" style={{ gap: 6, alignItems: 'center', fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={graded}
                  onChange={(e) => setGraded(e.target.checked)}
                />
                <span>
                  <strong>Graded</strong> (include in faculty file &amp; CO attainment)
                </span>
              </label>
              {graded ? (
                <div className="row" style={{ gap: 6, alignItems: 'center' }}>
                  <label className="label" htmlFor="assign-co" style={{ margin: 0 }}>
                    Mapped CO:
                  </label>
                  <select
                    id="assign-co"
                    className="input field-sm"
                    value={coCode}
                    onChange={(e) => setCoCode(e.target.value)}
                  >
                    {(outcomes.length > 0
                      ? outcomes.map((o) => o.code)
                      : ['CO1', 'CO2', 'CO3', 'CO4', 'CO5']
                    ).map((code) => (
                      <option key={code} value={code}>
                        {code}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <Chip tone="neutral">Ungraded practice (single question column)</Chip>
              )}
            </div>

            {/* Assist AI Drafting Box */}
            <div
              style={{
                marginTop: 14,
                padding: 12,
                border: '1px solid var(--assist, #d97706)',
                borderRadius: 10,
                background: 'rgba(217, 119, 6, 0.06)',
              }}
            >
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                <div>
                  <strong style={{ fontSize: 13 }}>Assist: Draft Questions with AI</strong>
                  <p className="muted" style={{ margin: '2px 0 0', fontSize: 12 }}>
                    Uses your Title above + selected Difficulty to draft questions cleanly.
                  </p>
                </div>
                <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <select
                    aria-label="AI Difficulty"
                    className="input field-sm"
                    value={aiDifficulty}
                    onChange={(e) => setAiDifficulty(e.target.value as 'easy' | 'medium' | 'hard')}
                  >
                    <option value="easy">Easy</option>
                    <option value="medium">Medium</option>
                    <option value="hard">Hard</option>
                  </select>
                  <input
                    type="number"
                    aria-label="Number of AI questions"
                    className="input field-sm mono"
                    min={1}
                    max={12}
                    style={{ width: 68 }}
                    value={aiCount}
                    onChange={(e) => setAiCount(Math.max(1, Math.min(12, Number(e.target.value) || 4)))}
                  />
                  <button
                    type="button"
                    className="btn btn-assist field-sm"
                    disabled={aiDrafting}
                    onClick={() => void handleDraftWithAi()}
                  >
                    {aiDrafting ? 'Drafting…' : 'Draft Questions'}
                  </button>
                </div>
              </div>
            </div>

            {/* Questions Section */}
            <div
              style={{
                marginTop: 14,
                padding: 14,
                border: '1px solid var(--line)',
                borderRadius: 10,
              }}
            >
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <strong style={{ fontSize: 13 }}>
                  {graded
                    ? `QUESTIONS & MARKS (TOTAL: ${liveDraftTotalMarks} MARKS)`
                    : 'QUESTIONS (UNGRADED)'}
                </strong>
                <button
                  type="button"
                  className="btn field-sm"
                  onClick={() =>
                    setQuestions((prev) => [
                      ...prev,
                      { id: `q${prev.length + 1}`, prompt: '', max_marks: graded ? 5 : 0 },
                    ])
                  }
                >
                  + Add more questions
                </button>
              </div>

              <div className="stack" style={{ marginTop: 10, gap: 8 }}>
                {questions.map((q, idx) => (
                  <div
                    key={q.id}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: graded ? '1fr 110px auto' : '1fr auto',
                      gap: 8,
                      alignItems: 'center',
                    }}
                  >
                    <input
                      className="input field-sm"
                      value={q.prompt}
                      onChange={(e) =>
                        setQuestions((prev) =>
                          prev.map((item, j) =>
                            j === idx ? { ...item, prompt: e.target.value } : item,
                          ),
                        )
                      }
                      placeholder={`Question ${idx + 1} prompt…`}
                    />
                    {graded ? (
                      <input
                        type="number"
                        className="input field-sm mono"
                        min={1}
                        max={100}
                        aria-label={`Marks for Question ${idx + 1}`}
                        value={q.max_marks}
                        onChange={(e) =>
                          setQuestions((prev) =>
                            prev.map((item, j) =>
                              j === idx ? { ...item, max_marks: Number(e.target.value) } : item,
                            ),
                          )
                        }
                      />
                    ) : null}
                    {questions.length > 1 ? (
                      <button
                        type="button"
                        className="btn field-sm"
                        onClick={() =>
                          setQuestions((prev) => prev.filter((_, j) => j !== idx))
                        }
                      >
                        Remove
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>

            <div className="row" style={{ marginTop: 14, justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => void handleCreate()}
              >
                {busy
                  ? 'Publishing…'
                  : kind === 'class_test'
                    ? 'Create Class Test'
                    : 'Publish Assignment'}
              </button>
            </div>
          </div>
        </div>
      ) : (assignments ?? []).length === 0 ? (
        <Empty
          title="No assignments or class tests yet"
          body="Create a PDF Assignment or Class Test so students can upload PDFs for annotated evaluation."
          action={
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setTab('create')}
            >
              + Create Assignment / Class Test
            </button>
          }
        />
      ) : (
        <div className="stack">
          {/* Grouped Assignment / Class Test Tiles */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))',
              gap: 12,
            }}
          >
            {(assignments ?? []).map((a) => {
              const subsForA = (allSubsCount ?? []).filter((s) => s.assignment_id === a.id);
              const evalDone = subsForA.filter((s) => Boolean(s.evaluated_at)).length;
              const isSelected = a.id === activeAssignId;
              const isClassTest = a.kind === 'class_test' || a.kind === 'assessment';

              return (
                <div
                  key={a.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    setSelectedAssignId(a.id);
                    setEvaluatorSubId('');
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedAssignId(a.id);
                    }
                  }}
                  style={{
                    cursor: 'pointer',
                    padding: 14,
                    borderRadius: 12,
                    border: isSelected ? '2px solid var(--accent)' : '1px solid var(--line)',
                    background: isSelected ? 'var(--bg-soft, rgba(14,165,233,0.06))' : 'var(--surface)',
                  }}
                >
                  <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    <Chip tone={isClassTest ? 'warn' : 'neutral'}>
                      {isClassTest ? 'Class Test' : 'Assignment'}
                    </Chip>
                    {a.graded ? (
                      <Chip tone="good">{a.total_marks} marks · {a.co_code}</Chip>
                    ) : (
                      <Chip tone="neutral">Ungraded</Chip>
                    )}
                  </div>
                  <h3 style={{ margin: '8px 0 4px', fontSize: 15 }}>{a.title}</h3>
                  <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
                    {a.kind === 'class_test' ? (
                      <Chip tone={a.class_test_active ? 'good' : 'warn'}>
                        {a.class_test_active ? 'Active in class' : 'Not activated'}
                      </Chip>
                    ) : null}
                    <Chip tone="neutral">
                      {a.allow_late_submission ? 'Late accepted' : 'Strict cutoff'}
                    </Chip>
                  </div>
                  <p className="muted" style={{ margin: 0, fontSize: 12 }}>
                    {subsForA.length} submitted · {evalDone} evaluated
                    {a.due_at ? ` · Due ${new Date(a.due_at).toLocaleDateString('en-IN')}` : ''}
                  </p>
                </div>
              );
            })}
          </div>

          {activeAssignment ? (
            <div className="card">
              <div className="card-head" style={{ flexWrap: 'wrap', gap: 10 }}>
                <div>
                  <h2 className="card-title">{activeAssignment.title}</h2>
                  <p className="muted" style={{ margin: '2px 0 0', fontSize: 12 }}>
                    {activeAssignment.kind === 'class_test'
                      ? 'In-class PDF submission window controlled below.'
                      : 'PDF submission and annotated online evaluation.'}
                    {activeAssignment.due_at
                      ? ` · Due ${new Date(activeAssignment.due_at).toLocaleString('en-IN')}`
                      : ''}
                    {activeAssignment.allow_late_submission
                      ? ' · Late submissions allowed'
                      : ' · Closes strictly at due time'}
                  </p>
                </div>
                <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  {activeAssignment.question_file_path ? (
                    <button
                      type="button"
                      className="btn field-sm"
                      onClick={() => void handleOpenQuestionPaper(activeAssignment)}
                    >
                      Open Question Paper ({activeAssignment.question_file_name || 'Document'})
                    </button>
                  ) : null}
                  {activeAssignment.kind === 'class_test' ? (
                    <button
                      type="button"
                      className={`btn field-sm ${activeAssignment.class_test_active ? '' : 'btn-primary'}`}
                      disabled={toggleBusyId === activeAssignment.id}
                      onClick={() =>
                        void handleToggleClassTest(
                          activeAssignment,
                          !activeAssignment.class_test_active,
                        )
                      }
                    >
                      {toggleBusyId === activeAssignment.id
                        ? 'Updating…'
                        : activeAssignment.class_test_active
                          ? 'Close Class Test'
                          : 'Activate Class Test'}
                    </button>
                  ) : null}
                </div>
              </div>

              <div className="card-body">
                {activeAssignment.instructions ? (
                  <p style={{ marginTop: 0, whiteSpace: 'pre-wrap' }}>
                    {activeAssignment.instructions}
                  </p>
                ) : null}

                {(submissions ?? []).length === 0 ? (
                  <Empty
                    title="No student PDFs submitted yet"
                    body={
                      activeAssignment.kind === 'class_test' && !activeAssignment.class_test_active
                        ? 'Click "Activate Class Test" above when you want students in this class to upload their PDF.'
                        : 'Student uploads will appear here for online script evaluation.'
                    }
                  />
                ) : (
                  <div className="table-wrap">
                    <table className="table">
                      <thead>
                        <tr>
                          <th>Roll No</th>
                          <th>Student</th>
                          <th>Submitted</th>
                          <th>Status</th>
                          <th>AI / Plag</th>
                          <th>Score</th>
                          <th>Evaluated At</th>
                          <th>Evaluate</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(submissions ?? []).map((sub) => {
                          const stu = studentProfileMap.get(sub.student_id);
                          return (
                            <tr key={sub.id}>
                              <td className="mono">{stu?.roll_no || '—'}</td>
                              <td>
                                <strong>{stu?.full_name ?? 'Student'}</strong>
                                <div className="muted" style={{ fontSize: 12 }}>
                                  {sub.file_name}
                                </div>
                              </td>
                              <td style={{ fontSize: 12 }}>
                                {new Date(sub.submitted_at).toLocaleString('en-IN')}
                              </td>
                              <td>
                                {sub.is_late ? (
                                  <Chip tone="warn">Late submission</Chip>
                                ) : (
                                  <Chip tone="good">On time</Chip>
                                )}
                              </td>
                              <td style={{ fontSize: 12 }}>
                                {sub.ai_score !== null || sub.plag_score !== null ? (
                                  <span className="mono">
                                    AI {sub.ai_score ?? 0}% · Match {sub.plag_score ?? 0}%
                                  </span>
                                ) : (
                                  <span className="muted">Not scanned</span>
                                )}
                              </td>
                              <td className="mono">
                                {sub.evaluated_at
                                  ? activeAssignment.graded
                                    ? `${sub.total_awarded ?? 0} / ${activeAssignment.total_marks}`
                                    : 'Reviewed'
                                  : 'Pending'}
                              </td>
                              <td style={{ fontSize: 12 }}>
                                {sub.evaluated_at ? (
                                  <span className="mono">
                                    {new Date(sub.evaluated_at).toLocaleString('en-IN')}
                                  </span>
                                ) : (
                                  <span className="muted">—</span>
                                )}
                              </td>
                              <td>
                                <button
                                  type="button"
                                  className={`btn field-sm ${sub.evaluated_at ? '' : 'btn-primary'}`}
                                  onClick={() => void handleOpenEvaluator(sub)}
                                >
                                  {sub.evaluated_at ? 'Review / Edit' : 'Evaluate'}
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          ) : null}
        </div>
      )}

      {evaluatorSub && activeAssignment ? (
        <PdfScriptEvaluatorModal
          key={evaluatorSub.id}
          open={Boolean(evaluatorSub)}
          assignment={activeAssignment}
          submission={evaluatorSub}
          studentLabel={{
            name: studentProfileMap.get(evaluatorSub.student_id)?.full_name ?? 'Student',
            roll_no: studentProfileMap.get(evaluatorSub.student_id)?.roll_no ?? '',
            email: studentProfileMap.get(evaluatorSub.student_id)?.email ?? '',
          }}
          pdfUrl={pdfUrl}
          plagBusy={plagBusy}
          onRunPlagCheck={handleAiPlagCheck}
          onSaveEvaluation={handleSaveEvaluation}
          onClose={() => setEvaluatorSubId('')}
        />
      ) : null}
    </div>
  );
}
