import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Banner, Card, Chip, Empty, Modal } from '../../../components/ui';
import { errorMessage } from '../../../lib/errors';
import { formatDateTimeIst } from '../../../lib/format';
import {
  buildPracticeSampleXlsx,
  parsePracticeQuestionsFromRows,
  readSpreadsheetRows,
} from '../../../lib/logic/questionSheet';
import { comparePrnLast4 } from '../../../lib/logic/roster';
import { fn, rpc, supabase } from '../../../lib/supabase';
import type { Course, CourseOutcome, QuestionRow, TestCaseRow } from '../../../lib/types';

interface PracticeTestCase {
  input: string;
  expected: string;
}

interface PracticeQuestion {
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
  visible_tests: PracticeTestCase[];
  hidden_tests: PracticeTestCase[];
  source?: 'ai' | 'manual' | 'reuse' | 'sheet';
  validated?: boolean;
  validation_note?: string;
  approved?: boolean;
  references?: Record<string, string>;
}

interface PracticeSetRow {
  id: string;
  course_id: string;
  title: string;
  topic: string;
  co_code: string;
  allowed_langs: string[];
  published: boolean;
  questions: PracticeQuestion[];
  created_at: string;
  updated_at: string;
}

interface PracticeProgressRow {
  student_id: string;
  full_name: string;
  roll_no: string;
  solved_count: number;
  updated_at: string | null;
}

const ALL_LANGS = [
  { id: 'c', label: 'C' },
  { id: 'cpp', label: 'C++' },
  { id: 'java', label: 'Java' },
  { id: 'python', label: 'Python' },
  { id: 'rust', label: 'Rust' },
  { id: 'go', label: 'Go' },
];

export function PracticeStep({
  course,
  outcomes,
  courseQuestions,
  testCases,
  onNotify,
}: {
  course: Course;
  outcomes: readonly CourseOutcome[];
  courseQuestions: readonly QuestionRow[];
  testCases: readonly TestCaseRow[];
  onNotify: (msg: string, ok: boolean) => void;
}) {
  const [sets, setSets] = useState<PracticeSetRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [topic, setTopic] = useState('');
  const [coCode, setCoCode] = useState(outcomes[0]?.code ?? 'CO1');
  const [langs, setLangs] = useState<string[]>([]);
  const [published, setPublished] = useState(false);
  const [draftQs, setDraftQs] = useState<PracticeQuestion[]>([]);
  const [busySave, setBusySave] = useState(false);
  const [busyAi, setBusyAi] = useState(false);
  const [validatingId, setValidatingId] = useState<string | null>(null);
  const [inspectQId, setInspectQId] = useState<string | null>(null);

  // Manual question form
  const [qTitle, setQTitle] = useState('');
  const [qStmt, setQStmt] = useState('');
  const [qDiff, setQDiff] = useState<'easy' | 'medium' | 'hard'>('easy');
  const [qVisIn, setQVisIn] = useState('');
  const [qVisOut, setQVisOut] = useState('');
  const [qHidIn, setQHidIn] = useState('');
  const [qHidOut, setQHidOut] = useState('');

  // Reuse modal, Progress modal & Assist count modal
  const [reuseOpen, setReuseOpen] = useState(false);
  const [assistOpen, setAssistOpen] = useState(false);
  const [assistCount, setAssistCount] = useState('3');
  const [progressSet, setProgressSet] = useState<PracticeSetRow | null>(null);
  const [progressRows, setProgressRows] = useState<PracticeProgressRow[]>([]);

  const loadSets = useCallback(async () => {
    setLoading(true);
    const { data, error } = await supabase
      .from('practice_sets')
      .select('*')
      .eq('course_id', course.id)
      .order('created_at', { ascending: false });
    if (error) {
      onNotify(errorMessage(error), false);
    } else {
      setSets((data ?? []) as PracticeSetRow[]);
    }
    setLoading(false);
  }, [course.id, onNotify]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      void loadSets();
    }, 0);
    return () => window.clearTimeout(t);
  }, [loadSets]);

  function resetForm() {
    setEditingId(null);
    setTitle('');
    setTopic('');
    setCoCode(outcomes[0]?.code ?? 'CO1');
    setLangs([]);
    setPublished(false);
    setDraftQs([]);
  }

  function loadForEdit(s: PracticeSetRow) {
    setEditingId(s.id);
    setTitle(s.title);
    setTopic(s.topic);
    setCoCode(s.co_code || outcomes[0]?.code || 'CO1');
    setLangs(s.allowed_langs.length > 0 ? [...s.allowed_langs] : ['c']);
    setPublished(s.published);
    setDraftQs([...(s.questions ?? [])]);
  }

  function openAssistPrompt() {
    const cleanTopic = (topic || title).trim();
    if (!cleanTopic) {
      onNotify('Enter a title or topic first so Assist knows what to draft.', false);
      return;
    }
    if (langs.length === 0) {
      onNotify('Select at least one allowed language first.', false);
      return;
    }
    setAssistOpen(true);
  }

  async function handleDraftWithAssist(requestedCount: number) {
    const cleanTopic = (topic || title).trim();
    if (!cleanTopic) {
      onNotify('Enter a title or topic first so Assist knows what to draft.', false);
      return;
    }
    if (langs.length === 0) {
      onNotify('Select at least one allowed language first.', false);
      return;
    }
    const count = Math.trunc(requestedCount);
    if (!Number.isFinite(count) || count < 1 || count > 15) {
      onNotify('Enter a number of questions between 1 and 15.', false);
      return;
    }
    setAssistOpen(false);
    setBusyAi(true);
    try {
      const res = await fn<{
        questions: Array<{
          title: string;
          statement: string;
          input_spec?: string;
          output_spec?: string;
          constraints?: string;
          sample_input?: string;
          sample_output?: string;
          difficulty?: 'easy' | 'medium' | 'hard';
          visible_tests: PracticeTestCase[];
          hidden_tests: PracticeTestCase[];
          references?: Record<string, string>;
        }>;
      }>('ai-generate', {
        kind: 'instant_test_bucket',
        course_id: course.id,
        topic: cleanTopic,
        slot: 1,
        bucket_size: count,
        difficulty: 'medium',
        co_code: coCode,
        visible_count: 2,
        hidden_count: 3,
        allowed_langs: langs,
        avoid_titles: draftQs.map((q) => q.title),
      });
      const added: PracticeQuestion[] = (res.questions ?? []).map((q, idx) => ({
        id: `pq_${Date.now()}_${idx}`,
        title: q.title,
        statement: q.statement,
        input_spec: q.input_spec ?? '',
        output_spec: q.output_spec ?? '',
        constraints: q.constraints ?? '',
        sample_input: q.sample_input ?? '',
        sample_output: q.sample_output ?? '',
        difficulty: q.difficulty ?? 'medium',
        co_code: coCode,
        visible_tests: q.visible_tests ?? [],
        hidden_tests: q.hidden_tests ?? [],
        source: 'ai',
        validated: false,
        approved: false,
        references: q.references ?? {},
      }));
      setDraftQs((prev) => [...prev, ...added]);
      onNotify(
        `Assist drafted ${added.length} practice ${added.length === 1 ? 'question' : 'questions'}. Validate and approve each before publishing.`,
        true,
      );
    } catch (err) {
      onNotify(errorMessage(err), false);
    } finally {
      setBusyAi(false);
    }
  }

  function handleAddManualQuestion() {
    if (!qTitle.trim() || !qStmt.trim()) {
      onNotify('Enter question title and problem statement.', false);
      return;
    }
    const vis = qVisOut.trim() ? [{ input: qVisIn, expected: qVisOut }] : [];
    const hid = qHidOut.trim() ? [{ input: qHidIn, expected: qHidOut }] : [];
    if (vis.length === 0 && hid.length === 0) {
      onNotify('Add at least one visible or hidden test case.', false);
      return;
    }
    setDraftQs((prev) => [
      ...prev,
      {
        id: `pq_${Date.now()}`,
        title: qTitle.trim(),
        statement: qStmt.trim(),
        difficulty: qDiff,
        co_code: coCode,
        visible_tests: vis,
        hidden_tests: hid,
        source: 'manual',
        validated: false,
        approved: false,
        references: {},
      },
    ]);
    setQTitle('');
    setQStmt('');
    setQVisIn('');
    setQVisOut('');
    setQHidIn('');
    setQHidOut('');
  }

  function handleReuseCourseQuestion(q: QuestionRow) {
    const qCases = testCases.filter((tc) => tc.question_id === q.id);
    const vis = qCases.filter((tc) => !tc.hidden).map((tc) => ({ input: tc.input, expected: tc.expected }));
    const hid = qCases.filter((tc) => tc.hidden).map((tc) => ({ input: tc.input, expected: tc.expected }));
    setDraftQs((prev) => [
      ...prev,
      {
        id: `pq_reuse_${q.id.slice(0, 8)}_${Date.now()}`,
        title: q.title,
        statement: q.statement,
        input_spec: q.input_spec,
        output_spec: q.output_spec,
        constraints: q.constraints,
        difficulty: q.difficulty,
        co_code: q.co_code || coCode,
        visible_tests: vis,
        hidden_tests: hid,
        source: 'reuse',
        validated: true,
        approved: true,
      },
    ]);
    onNotify(`Added "${q.title}" to practice set.`, true);
  }

  function handleDownloadSampleSheet() {
    const bytes = buildPracticeSampleXlsx(coCode);
    const blob = new Blob([bytes.buffer as ArrayBuffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'practice_questions_sample.xlsx';
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleUploadSheet(file: File | null) {
    if (!file) return;
    try {
      const rawRows = await readSpreadsheetRows(file);
      const parsed = parsePracticeQuestionsFromRows(rawRows, coCode);
      if (parsed.length === 0) {
        onNotify('No valid questions found. Use the sample sheet columns (title, statement, test cases).', false);
        return;
      }
      const added: PracticeQuestion[] = parsed.map((q, idx) => ({
        id: `pq_sheet_${Date.now()}_${idx}`,
        ...q,
        source: 'sheet',
        validated: false,
        approved: false,
        references: q.references ?? {},
      }));
      setDraftQs((prev) => [...prev, ...added]);
      onNotify(`Loaded ${added.length} question(s) from ${file.name}. Review/approve before publishing.`, true);
    } catch {
      onNotify('Could not read Excel/CSV file. Use .xlsx or .csv matching the sample sheet.', false);
    }
  }

  async function validateDraftQuestion(qId: string) {
    const q = draftQs.find((x) => x.id === qId);
    if (!q) return;
    if (langs.length === 0) {
      onNotify('Select at least one allowed language first.', false);
      return;
    }
    if (!q.title.trim() || !q.statement.trim() || (q.visible_tests.length === 0 && q.hidden_tests.length === 0)) {
      onNotify('Question needs title, statement, and at least 1 test case to validate.', false);
      return;
    }
    const refs = q.references ?? {};
    const missingLangs = langs.filter((l) => !(refs[l] ?? '').trim());
    if (missingLangs.length > 0) {
      onNotify(`Reference solution code is required for: ${missingLangs.join(', ')}. Click Inspect to add it.`, false);
      return;
    }
    setValidatingId(qId);
    try {
      const res = await fn<{ valid: boolean; validation_note: string }>('validate-question', {
        draft: {
          course_id: course.id,
          allowed_langs: langs,
          visible_tests: q.visible_tests,
          hidden_tests: q.hidden_tests,
          references: refs,
        },
      });
      setDraftQs((prev) =>
        prev.map((x) =>
          x.id === qId
            ? {
                ...x,
                validated: res.valid,
                validation_note: res.validation_note,
                approved: res.valid ? x.approved : false,
              }
            : x,
        ),
      );
      onNotify(
        res.valid
          ? `Validated "${q.title}": ${res.validation_note}`
          : `Validation failed for "${q.title}": ${res.validation_note}`,
        res.valid,
      );
    } catch (err) {
      onNotify(errorMessage(err), false);
    } finally {
      setValidatingId(null);
    }
  }

  function toggleApproveQuestion(qId: string) {
    const q = draftQs.find((x) => x.id === qId);
    if (!q) return;
    if (!q.approved && q.source === 'ai' && !q.validated) {
      onNotify('Validate the Assist-drafted question first before approving.', false);
      return;
    }
    setDraftQs((prev) =>
      prev.map((x) => (x.id === qId ? { ...x, approved: !x.approved } : x)),
    );
  }

  async function handleSaveSet(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) {
      onNotify('Practice set title is required.', false);
      return;
    }
    if (langs.length === 0) {
      onNotify('Select at least one allowed language.', false);
      return;
    }
    if (draftQs.length === 0) {
      onNotify('Add at least 1 question before saving.', false);
      return;
    }
    if (published && draftQs.some((q) => !q.approved)) {
      onNotify('All questions must be validated and approved before publishing to students.', false);
      return;
    }
    setBusySave(true);
    try {
      await rpc('faculty_upsert_practice_set', {
        p_course_id: course.id,
        p_title: title.trim(),
        p_topic: topic.trim(),
        p_co_code: coCode,
        p_allowed_langs: langs.length > 0 ? langs : ['c'],
        p_questions: draftQs,
        p_published: published,
        p_set_id: editingId,
      });
      onNotify(editingId ? 'Practice set updated.' : 'Practice set saved.', true);
      resetForm();
      await loadSets();
    } catch (err) {
      onNotify(errorMessage(err), false);
    } finally {
      setBusySave(false);
    }
  }

  async function openProgress(s: PracticeSetRow) {
    setProgressSet(s);
    try {
      const rows = await rpc<PracticeProgressRow[]>('faculty_list_practice_progress', { p_set_id: s.id });
      const sorted = [...(rows ?? [])].sort(
        (a, b) => comparePrnLast4(a.roll_no ?? '', b.roll_no ?? '') || a.full_name.localeCompare(b.full_name),
      );
      setProgressRows(sorted);
    } catch (err) {
      onNotify(errorMessage(err), false);
    }
  }

  const reusableQuestions = courseQuestions.filter((q) => q.status === 'approved' || q.valid);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Banner tone="info">
        Practice sets are unproctored and ungraded. They track completion only and never affect internal or end-sem marks.
      </Banner>

      <Card
        title={editingId ? 'Edit practice set' : 'Create practice set'}
        actions={
          editingId ? (
            <button type="button" className="btn field-sm" onClick={resetForm}>
              Cancel edit
            </button>
          ) : null
        }
      >
        <form onSubmit={(e) => void handleSaveSet(e)} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="grid-3">
            <label className="field-label">
              Title
              <input
                type="text"
                className="field"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Week 3 Array Practice"
                required
              />
            </label>
            <label className="field-label">
              Topic
              <input
                type="text"
                className="field"
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                placeholder="e.g. Arrays, Searching"
              />
            </label>
            <label className="field-label">
              Course outcome
              <select className="field" value={coCode} onChange={(e) => setCoCode(e.target.value)}>
                {outcomes.length > 0 ? (
                  outcomes.map((o) => (
                    <option key={o.id} value={o.code}>
                      {o.code}
                    </option>
                  ))
                ) : (
                  <option value="CO1">CO1</option>
                )}
              </select>
            </label>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'center', fontSize: 13 }}>
            <span style={{ color: 'var(--muted)' }}>Allowed languages:</span>
            {ALL_LANGS.map((lg) => (
              <label key={lg.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <input
                  type="checkbox"
                  checked={langs.includes(lg.id)}
                  onChange={(e) =>
                    setLangs((prev) =>
                      e.target.checked ? [...prev, lg.id] : prev.filter((x) => x !== lg.id),
                    )
                  }
                />
                <span>{lg.label}</span>
              </label>
            ))}
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginLeft: 'auto' }}>
              <input type="checkbox" checked={published} onChange={(e) => setPublished(e.target.checked)} />
              <span>Publish to students immediately</span>
            </label>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <button
              type="button"
              className="btn btn-assist"
              disabled={busyAi}
              onClick={openAssistPrompt}
            >
              {busyAi ? 'Drafting…' : 'Draft with Assist'}
            </button>
            <button type="button" className="btn" onClick={() => setReuseOpen(true)}>
              Reuse from course questions ({reusableQuestions.length})
            </button>
            <button type="button" className="btn" onClick={handleDownloadSampleSheet}>
              Download sample Excel (.xlsx)
            </button>
            <label className="btn" style={{ cursor: 'pointer' }}>
              Upload Excel / CSV
              <input
                type="file"
                accept=".xlsx,.csv"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const f = e.target.files?.[0] ?? null;
                  e.target.value = '';
                  void handleUploadSheet(f);
                }}
              />
            </label>
          </div>

          <div style={{ padding: 12, border: '1px solid var(--border)', borderRadius: 8, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <strong style={{ fontSize: 13 }}>Add manual question</strong>
            <div className="grid-2">
              <input
                type="text"
                className="field"
                placeholder="Question title"
                value={qTitle}
                onChange={(e) => setQTitle(e.target.value)}
              />
              <select
                className="field"
                value={qDiff}
                onChange={(e) => setQDiff(e.target.value as 'easy' | 'medium' | 'hard')}
              >
                <option value="easy">Easy</option>
                <option value="medium">Medium</option>
                <option value="hard">Hard</option>
              </select>
            </div>
            <textarea
              className="field"
              rows={2}
              placeholder="Problem statement"
              value={qStmt}
              onChange={(e) => setQStmt(e.target.value)}
            />
            <div className="grid-2">
              <input
                type="text"
                className="field mono"
                placeholder="Visible test input"
                value={qVisIn}
                onChange={(e) => setQVisIn(e.target.value)}
              />
              <input
                type="text"
                className="field mono"
                placeholder="Visible test expected output"
                value={qVisOut}
                onChange={(e) => setQVisOut(e.target.value)}
              />
              <input
                type="text"
                className="field mono"
                placeholder="Hidden test input"
                value={qHidIn}
                onChange={(e) => setQHidIn(e.target.value)}
              />
              <input
                type="text"
                className="field mono"
                placeholder="Hidden test expected output"
                value={qHidOut}
                onChange={(e) => setQHidOut(e.target.value)}
              />
            </div>
            <div>
              <button type="button" className="btn field-sm" onClick={handleAddManualQuestion}>
                Add question to set
              </button>
            </div>
          </div>

          {draftQs.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <strong style={{ fontSize: 13 }}>
                Questions in set ({draftQs.length}) · Approved {draftQs.filter((q) => q.approved).length}/{draftQs.length}
              </strong>
              {draftQs.map((q, idx) => (
                <div
                  key={q.id}
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 8,
                    padding: '10px 12px',
                    border: '1px solid var(--border)',
                    borderRadius: 6,
                    fontSize: 13,
                  }}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                      <strong>Q{idx + 1}. {q.title}</strong>
                      <Chip tone={q.approved ? 'good' : 'warn'}>
                        {q.approved ? 'Approved' : 'Pending approval'}
                      </Chip>
                      <Chip tone={q.validated ? 'good' : 'neutral'}>
                        {q.validated ? 'Validated' : 'Not validated'}
                      </Chip>
                    </div>
                    <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                      {q.difficulty} · {q.visible_tests.length} visible / {q.hidden_tests.length} hidden
                      {q.validation_note ? ` · ${q.validation_note}` : ''}
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn field-sm"
                      onClick={() => setInspectQId(q.id)}
                    >
                      Inspect
                    </button>
                    <button
                      type="button"
                      className="btn field-sm"
                      disabled={validatingId === q.id}
                      onClick={() => void validateDraftQuestion(q.id)}
                    >
                      {validatingId === q.id ? 'Validating…' : 'Validate'}
                    </button>
                    <button
                      type="button"
                      className={q.approved ? 'btn field-sm' : 'btn btn-primary field-sm'}
                      onClick={() => toggleApproveQuestion(q.id)}
                    >
                      {q.approved ? 'Unapprove' : 'Approve'}
                    </button>
                    <button
                      type="button"
                      className="btn field-sm"
                      onClick={() => setDraftQs((prev) => prev.filter((x) => x.id !== q.id))}
                    >
                      Remove
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          <div>
            <button type="submit" className="btn btn-primary" disabled={busySave || draftQs.length === 0}>
              {busySave ? 'Saving…' : editingId ? 'Update practice set' : 'Save practice set'}
            </button>
          </div>
        </form>
      </Card>

      <Card title="Published & draft practice sets">
        {loading ? (
          <div style={{ fontSize: 13, color: 'var(--muted)' }}>Loading practice sets…</div>
        ) : sets.length === 0 ? (
          <Empty title="No practice sets yet" body="Create a practice set above for students to solve anytime." />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {sets.map((s) => (
              <div
                key={s.id}
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 10,
                  padding: 12,
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <strong>{s.title}</strong>
                    <Chip tone={s.published ? 'good' : 'neutral'}>
                      {s.published ? 'Published' : 'Draft'}
                    </Chip>
                  </div>
                  <div style={{ fontSize: 12.5, color: 'var(--muted)', marginTop: 2 }}>
                    {s.topic || 'General'} · {s.co_code || 'CO1'} · {(s.questions ?? []).length} questions · Updated {formatDateTimeIst(s.updated_at)}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button type="button" className="btn field-sm" onClick={() => void openProgress(s)}>
                    Progress
                  </button>
                  <button type="button" className="btn field-sm" onClick={() => loadForEdit(s)}>
                    Edit
                  </button>
                  <button
                    type="button"
                    className="btn field-sm"
                    onClick={async () => {
                      try {
                        await rpc('faculty_toggle_practice_publish', { p_set_id: s.id, p_published: !s.published });
                        await loadSets();
                      } catch (err) {
                        onNotify(errorMessage(err), false);
                      }
                    }}
                  >
                    {s.published ? 'Unpublish' : 'Publish'}
                  </button>
                  <button
                    type="button"
                    className="btn field-sm"
                    onClick={async () => {
                      if (!window.confirm(`Delete "${s.title}"?`)) return;
                      await rpc('faculty_delete_practice_set', { p_set_id: s.id });
                      await loadSets();
                    }}
                  >
                    Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Modal open={reuseOpen} title="Reuse course questions" onClose={() => setReuseOpen(false)}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: '65vh', overflowY: 'auto' }}>
          {reusableQuestions.length === 0 ? (
            <Empty title="No course questions yet" body="Add or approve lab questions in Step 4 first." />
          ) : (
            reusableQuestions.map((q) => (
              <div
                key={q.id}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 8,
                  padding: 8,
                  border: '1px solid var(--border)',
                  borderRadius: 6,
                  fontSize: 13,
                }}
              >
                <span>
                  <strong>{q.title}</strong> · {q.co_code} · {q.difficulty}
                </span>
                <button type="button" className="btn btn-primary field-sm" onClick={() => handleReuseCourseQuestion(q)}>
                  Add
                </button>
              </div>
            ))
          )}
        </div>
      </Modal>

      <Modal
        open={progressSet !== null}
        title={progressSet ? `Practice progress · ${progressSet.title}` : 'Practice progress'}
        onClose={() => setProgressSet(null)}
      >
        <div style={{ maxHeight: '65vh', overflowY: 'auto' }}>
          <table style={{ width: '100%', fontSize: 13, borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border)' }}>
                <th style={{ padding: 6 }}>Roll No</th>
                <th style={{ padding: 6 }}>Student</th>
                <th style={{ padding: 6 }}>Solved</th>
                <th style={{ padding: 6 }}>Last activity</th>
              </tr>
            </thead>
            <tbody>
              {progressRows.map((r) => (
                <tr key={r.student_id} style={{ borderBottom: '1px solid var(--border)' }}>
                  <td className="mono" style={{ padding: 6 }}>{r.roll_no || '—'}</td>
                  <td style={{ padding: 6 }}>{r.full_name}</td>
                  <td className="mono" style={{ padding: 6 }}>
                    {r.solved_count}/{(progressSet?.questions ?? []).length}
                  </td>
                  <td style={{ padding: 6, color: 'var(--muted)' }}>
                    {r.updated_at ? formatDateTimeIst(r.updated_at) : 'Not started'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Modal>
      <Modal
        open={inspectQId !== null}
        title={(() => {
          const iq = draftQs.find((x) => x.id === inspectQId);
          return iq ? `Inspect question · ${iq.title}` : 'Inspect question';
        })()}
        onClose={() => setInspectQId(null)}
      >
        {(() => {
          const iq = draftQs.find((x) => x.id === inspectQId);
          if (!iq) return null;
          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxHeight: '72vh', overflowY: 'auto', paddingRight: 4, paddingBottom: 16, fontSize: 13 }}>
              <div style={{ flexShrink: 0 }}>
                <strong>Statement</strong>
                <p style={{ margin: '4px 0 0', whiteSpace: 'pre-wrap' }}>{iq.statement}</p>
              </div>
              <div style={{ flexShrink: 0 }}>
                <strong>Visible tests ({iq.visible_tests.length})</strong>
                {iq.visible_tests.map((tc, i) => (
                  <pre
                    key={i}
                    className="mono"
                    style={{ flexShrink: 0, margin: '4px 0', padding: 8, background: '#141413', color: '#E8E6DF', borderRadius: 6, fontSize: 12, overflowX: 'auto', whiteSpace: 'pre-wrap' }}
                  >
                    {`In: ${tc.input}\nOut: ${tc.expected}`}
                  </pre>
                ))}
              </div>
              <div style={{ flexShrink: 0 }}>
                <strong>Hidden tests ({iq.hidden_tests.length})</strong>
                {iq.hidden_tests.map((tc, i) => (
                  <pre
                    key={i}
                    className="mono"
                    style={{ flexShrink: 0, margin: '4px 0', padding: 8, background: '#141413', color: '#E8E6DF', borderRadius: 6, fontSize: 12, overflowX: 'auto', whiteSpace: 'pre-wrap' }}
                  >
                    {`In: ${tc.input}\nOut: ${tc.expected}`}
                  </pre>
                ))}
              </div>
              {langs.map((lg) => (
                <label key={lg} className="field-label" style={{ flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  Reference solution ({lg})
                  <textarea
                    className="field mono"
                    rows={10}
                    style={{ minHeight: 200, resize: 'vertical', background: '#141413', color: '#E8E6DF', borderColor: '#2C2B28', lineHeight: 1.5, fontSize: 12.5 }}
                    value={(iq.references ?? {})[lg] ?? ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      setDraftQs((prev) =>
                        prev.map((x) =>
                          x.id === iq.id
                            ? { ...x, validated: false, approved: false, references: { ...(x.references ?? {}), [lg]: val } }
                            : x,
                        ),
                      );
                    }}
                    placeholder={`Paste ${lg} reference code to validate test cases`}
                  />
                </label>
              ))}
            </div>
          );
        })()}
      </Modal>
      <Modal
        open={assistOpen}
        title="Draft with Assist"
        onClose={() => setAssistOpen(false)}
      >
        <form
          style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
          onSubmit={(e) => {
            e.preventDefault();
            void handleDraftWithAssist(Number(assistCount));
          }}
        >
          <label className="field-label">
            How many questions do you want to draft? (1–15)
            <input
              type="number"
              className="field"
              min={1}
              max={15}
              value={assistCount}
              onChange={(e) => setAssistCount(e.target.value)}
              autoFocus
            />
          </label>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn" onClick={() => setAssistOpen(false)}>
              Cancel
            </button>
            <button type="submit" className="btn btn-assist" disabled={busyAi}>
              {busyAi ? 'Drafting…' : 'Draft'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
