import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Banner, Card, Chip, Empty, Modal } from '../../../components/ui';
import { InstantTestAttendanceReport, type AttendanceReportRow } from '../../../components/InstantTestAttendanceReport';
import { InstantTestPerformanceReport } from '../../../components/InstantTestPerformanceReport';
import { downloadCsv } from '../../../lib/csv';
import { errorMessage } from '../../../lib/errors';
import { formatDateTimeIst, formatShortIst, formatTimeOnlyIst } from '../../../lib/format';
import {
  computeQuestionTimings,
  formatAttemptStatus,
  formatDurationSec,
} from '../../../lib/logic/instantProgress';
import { comparePrnLast4 } from '../../../lib/logic/roster';
import { useSession } from '../../../lib/session';
import { fn, rpc, supabase } from '../../../lib/supabase';
import type { Batch, Course, CourseOutcome, Enrollment, Profile } from '../../../lib/types';

type AttemptFilterKey = 'all' | 'live' | 'flagged' | 'lapsed' | 'submitted' | 'not_started';

function matchesAttemptFilter(
  a: InstantAttemptRow | undefined,
  filter: AttemptFilterKey,
  search: string,
  prn: string,
  name: string,
): boolean {
  const q = search.trim().toLowerCase();
  if (q && !prn.toLowerCase().includes(q) && !name.toLowerCase().includes(q)) {
    return false;
  }
  if (filter === 'all') return true;
  if (!a) return filter === 'not_started';
  if (filter === 'not_started') return false;
  if (filter === 'flagged') {
    return Boolean(a.cheating_marked || a.auto_submitted_breach || a.active_hold_rule || (a.warning_count ?? 0) > 0);
  }
  if (filter === 'lapsed') {
    return Boolean(a.submitted_at && a.ended_reason === 'time_expired' && !a.auto_submitted_breach && !a.cheating_marked);
  }
  if (filter === 'submitted') {
    return Boolean(a.submitted_at);
  }
  if (filter === 'live') {
    return !a.submitted_at && !a.auto_submitted_breach && !a.active_hold_rule && !a.cheating_marked;
  }
  return true;
}

function AttemptFilterBar({
  search,
  onSearch,
  filter,
  onFilter,
  includeNotStarted = false,
}: {
  search: string;
  onSearch: (v: string) => void;
  filter: AttemptFilterKey;
  onFilter: (k: AttemptFilterKey) => void;
  includeNotStarted?: boolean;
}) {
  const tabs: Array<{ key: AttemptFilterKey; label: string }> = [
    { key: 'all', label: 'All' },
    { key: 'live', label: 'Live' },
    { key: 'flagged', label: 'Flagged / Hold' },
    { key: 'lapsed', label: 'Time lapsed' },
    { key: 'submitted', label: 'Submitted' },
  ];
  if (includeNotStarted) tabs.push({ key: 'not_started', label: 'Not started' });
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
      <input
        type="search"
        value={search}
        onChange={(e) => onSearch(e.target.value)}
        placeholder="Search PRN or student name…"
        aria-label="Search PRN or student name"
        className="field field-sm"
        style={{ minWidth: 210, maxWidth: 280 }}
      />
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {tabs.map((t) => {
          const active = filter === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => onFilter(t.key)}
              style={{
                padding: '4px 10px',
                borderRadius: 999,
                border: active ? '1px solid var(--brand-light, #007AFF)' : '1px solid var(--border)',
                background: active ? 'var(--brand-light, #007AFF)' : 'var(--surface-alt)',
                color: active ? '#FFFFFF' : 'var(--ink)',
                fontSize: 11.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {t.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function getAttemptQuestionTimings(a: InstantAttemptRow, questionCount: number) {
  const answerSubmittedMap: Record<string, string | undefined> = {};
  for (const [qid, ans] of Object.entries(a.answers ?? {})) {
    if (ans?.submitted_at) answerSubmittedMap[qid] = ans.submitted_at;
  }
  return computeQuestionTimings({
    assignedQuestionIds: a.assigned_question_ids,
    answerKeys: Object.keys(a.answers ?? {}),
    questionCount,
    startedAt: a.started_at,
    submittedAt: a.submitted_at,
    questionStartedAt: a.question_started_at,
    answerSubmittedAt: answerSubmittedMap,
    lockedIdx: a.locked_idx,
  });
}

interface InstantTestCase {
  input: string;
  expected: string;
}

interface InstantQuestionDraft {
  id: string;
  slot: number;
  variant: number;
  title: string;
  statement: string;
  input_spec: string;
  output_spec: string;
  constraints: string;
  sample_input: string;
  sample_output: string;
  difficulty: 'easy' | 'medium' | 'hard';
  marks: number;
  co_code: string;
  visible_marks: number;
  hidden_marks: number;
  visible_tests: InstantTestCase[];
  hidden_tests: InstantTestCase[];
  references?: Record<string, string>;
  validated?: boolean;
  validation_note?: string;
  approved?: boolean;
}

interface InstantPretestDraft {
  id: string;
  stem: string;
  options: [string, string, string, string];
  correct_index: number;
}

interface InstantTestRow {
  id: string;
  test_code: string;
  topic: string;
  total_marks: number;
  question_count: number;
  difficulty: string;
  co_code: string;
  visible_count: number;
  hidden_count: number;
  visible_marks: number;
  hidden_marks: number;
  pretest_count: number;
  pretest_difficulty: string;
  pretest_marks: number;
  posttest_count?: number;
  posttest_marks?: number;
  viva_marks: number;
  scope_type: 'class' | 'batch' | 'students';
  target_batch_ids?: string[];
  target_student_ids?: string[];
  reopened_from_test_id?: string | null;
  status: 'scheduled' | 'active' | 'closed' | 'finalized';
  scheduled_at: string | null;
  conducted_at: string | null;
  allowed_langs: string[];
  questions?: Array<{
    id?: string;
    slot?: number;
    title: string;
    statement: string;
    difficulty: string;
    marks: number;
    co_code?: string;
    visible_marks?: number;
    hidden_marks?: number;
  }>;
  active: boolean;
  total_duration_minutes?: number;
  is_scheduled_exam?: boolean;
  scheduled_exam_key?: string | null;
  created_at: string;
}

interface ScheduledExamBlueprint {
  key: string;
  label: string;
  marks: number;
  coId: string;
  coCode: string;
  scheduledDate: string;
  vivaMarks: number;
}

interface InstantParticipantRow {
  id: string;
  test_id: string;
  student_id: string;
  batch_id: string | null;
  attendance_status: 'pending' | 'present' | 'absent';
  added_manually: boolean;
  approval_status?: 'pending' | 'approved' | 'rejected';
  requested_via_code?: boolean;
  requested_prn?: string | null;
  requested_name?: string | null;
}

interface InstantAnswerItem {
  lang?: string;
  code?: string;
  visible_passed?: number;
  visible_total?: number;
  hidden_passed?: number;
  hidden_total?: number;
  visible_marks_earned?: number;
  hidden_marks_earned?: number;
  marks_awarded?: number;
  submitted_at?: string;
}

interface InstantAttemptRow {
  id: string;
  test_id: string;
  student_id: string;
  prn: string;
  student_name: string;
  answers: Record<string, InstantAnswerItem>;
  assigned_question_ids?: string[] | null;
  question_started_at?: Record<string, string> | null;
  pretest_score: number;
  coding_score: number;
  coding_override_score: number | null;
  override_reason: string;
  code_approved: boolean;
  viva_score: number;
  final_score: number;
  total_score: number;
  marks_approved: boolean;
  approved_at: string | null;
  submitted_at: string | null;
  started_at: string;
  warning_count?: number;
  integrity_score?: number;
  reset_count?: number;
  auto_submitted_breach?: boolean;
  cheating_marked?: boolean;
  ended_reason?: string | null;
  last_heartbeat_at?: string | null;
  active_hold_rule?: string | null;
  locked_idx?: number[] | null;
}

interface InstantProctorEventRow {
  id: string;
  instant_attempt_id: string | null;
  rule_id: string;
  level: string;
  detail: string;
  duration_sec: number;
  at: string;
}

const ALL_LANGS = [
  { id: 'c', label: 'C' },
  { id: 'cpp', label: 'C++' },
  { id: 'java', label: 'Java' },
  { id: 'python', label: 'Python' },
  { id: 'rust', label: 'Rust' },
  { id: 'go', label: 'Go' },
] as const;

export function InstantTestStep({
  course,
  outcomes,
  batches = [],
  enrollments = [],
  studentProfiles = [],
  onNotify,
}: {
  course: Course;
  outcomes: readonly CourseOutcome[];
  batches?: readonly Batch[];
  enrollments?: readonly Enrollment[];
  studentProfiles?: readonly Profile[];
  onNotify: (msg: string, ok: boolean) => void;
}) {
  const { profile, institution } = useSession();
  const [topic, setTopic] = useState('');
  const [questionCount, setQuestionCount] = useState(2);
  const [difficulty, setDifficulty] = useState<'easy' | 'medium' | 'hard' | 'mixed'>('medium');
  const [coId, setCoId] = useState(outcomes[0]?.id ?? '');
  const [visibleCount, setVisibleCount] = useState(2);
  const [hiddenCount, setHiddenCount] = useState(3);
  const [visibleMarks, setVisibleMarks] = useState(4);
  const [hiddenMarks, setHiddenMarks] = useState(6);

  const [pretestCount, setPretestCount] = useState(0);
  const [pretestDifficulty, setPretestDifficulty] = useState<'easy' | 'medium' | 'hard' | 'mixed'>('medium');
  const [pretestMarks, setPretestMarks] = useState(0);
  const [pretestQuestions, setPretestQuestions] = useState<InstantPretestDraft[]>([]);
  const [posttestCount, setPosttestCount] = useState(0);
  const [posttestDifficulty, setPosttestDifficulty] = useState<'easy' | 'medium' | 'hard' | 'mixed'>('medium');
  const [posttestMarks, setPosttestMarks] = useState(0);
  const [vivaMarks, setVivaMarks] = useState(0);
  const [slotDifficulties, setSlotDifficulties] = useState<Array<'easy' | 'medium' | 'hard' | 'mixed'>>(['medium', 'medium']);
  const [slotCoIds, setSlotCoIds] = useState<string[]>([outcomes[0]?.id ?? '', outcomes[0]?.id ?? '']);
  const [sameDurationPerQ, setSameDurationPerQ] = useState(true);
  const [totalDurationMinutes, setTotalDurationMinutes] = useState(60);
  const [slotDurations, setSlotDurations] = useState<number[]>([30, 30]);
  const [markMatrixApproved, setMarkMatrixApproved] = useState(false);

  const [scopeType, setScopeType] = useState<'class' | 'batch' | 'students'>('class');
  const [targetBatchIds, setTargetBatchIds] = useState<string[]>([]);
  const [targetStudentIds, setTargetStudentIds] = useState<string[]>([]);
  const [activateNow, setActivateNow] = useState(false);
  const [scheduledAt, setScheduledAt] = useState('');
  const [proctorLevel, setProctorLevel] = useState<1 | 2 | 3>(2);
  const [proctorCamera, setProctorCamera] = useState(false);
  const [proctorMic, setProctorMic] = useState(false);

  const [langs, setLangs] = useState<string[]>(() =>
    course.allowed_langs.length > 0 ? [...course.allowed_langs] : ['c', 'python'],
  );
  const [questions, setQuestions] = useState<InstantQuestionDraft[]>([]);
  const [activeSlot, setActiveSlot] = useState(1);
  const [activeVariant, setActiveVariant] = useState(1);
  const [activeRefLang, setActiveRefLang] = useState<string>('c');
  const [validatingId, setValidatingId] = useState<string | null>(null);
  const [genProgress, setGenProgress] = useState('');

  const [tests, setTests] = useState<InstantTestRow[]>([]);
  const [attemptsByTest, setAttemptsByTest] = useState<Record<string, InstantAttemptRow[]>>({});
  const [participantsByTest, setParticipantsByTest] = useState<Record<string, InstantParticipantRow[]>>({});
  const [proctorEvents, setProctorEvents] = useState<InstantProctorEventRow[]>([]);
  const [viewMode, setViewMode] = useState<'dashboard' | 'create' | 'detail'>('dashboard');
  const [scheduledExamCtx, setScheduledExamCtx] = useState<ScheduledExamBlueprint | null>(null);
  const [editScheduledTest, setEditScheduledTest] = useState<InstantTestRow | null>(null);
  const [editTopic, setEditTopic] = useState('');
  const [editScheduledAt, setEditScheduledAt] = useState('');
  const [editDuration, setEditDuration] = useState(60);
  const [editIsScheduledExam, setEditIsScheduledExam] = useState(false);
  const [editScheduledExamKey, setEditScheduledExamKey] = useState('');
  const [previewAssignments, setPreviewAssignments] = useState<
    Array<{ student_id: string; prn: string; full_name: string; assigned_titles: string[] }>
  >([]);
  const [previewAssignLoading, setPreviewAssignLoading] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'scheduled' | 'finalized'>('all');
  const [selectedTestId, setSelectedTestId] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<'monitor' | 'preview' | 'marks'>('monitor');
  const [busy, setBusy] = useState(false);

  // Modals: attendance & activate, add live students, code inspect & grade, roll-no report
  const [attendanceTest, setAttendanceTest] = useState<InstantTestRow | null>(null);
  const [presentIds, setPresentIds] = useState<string[]>([]);
  const [addStudentTest, setAddStudentTest] = useState<InstantTestRow | null>(null);
  const [addStudentIds, setAddStudentIds] = useState<string[]>([]);
  const [inspectCtx, setInspectCtx] = useState<{ test: InstantTestRow; attempt: InstantAttemptRow } | null>(null);
  const [gradeApprove, setGradeApprove] = useState(true);
  const [gradeOverride, setGradeOverride] = useState('');
  const [gradeReason, setGradeReason] = useState('');
  const [gradeViva, setGradeViva] = useState('0');
  const [inlineOverrides, setInlineOverrides] = useState<Record<string, string>>({});
  const [inlineReasons, setInlineReasons] = useState<Record<string, string>>({});
  const [reportCtx, setReportCtx] = useState<{ test: InstantTestRow; kind: 'marks' | 'attendance' } | null>(null);
  const [studentSearch, setStudentSearch] = useState('');
  const [attemptFilter, setAttemptFilter] = useState<AttemptFilterKey>('all');
  const [reopenSourceTest, setReopenSourceTest] = useState<InstantTestRow | null>(null);
  const [reopenScope, setReopenScope] = useState<'class' | 'batch' | 'students'>('batch');
  const [reopenBatchIds, setReopenBatchIds] = useState<string[]>([]);
  const [reopenStudentIds, setReopenStudentIds] = useState<string[]>([]);
  const [reopenStudentSearch, setReopenStudentSearch] = useState('');
  const [reopenActivateNow, setReopenActivateNow] = useState(true);
  const [reopenScheduledAt, setReopenScheduledAt] = useState('');
  const [departmentName, setDepartmentName] = useState('Computer Science and Engineering');

  useEffect(() => {
    let cancelled = false;
    void supabase
      .from('departments')
      .select('name')
      .eq('id', course.department_id)
      .maybeSingle<{ name: string }>()
      .then(({ data }) => {
        if (!cancelled && data?.name) setDepartmentName(data.name);
      });
    return () => {
      cancelled = true;
    };
  }, [course.department_id]);
  const [liveInspectAttemptId, setLiveInspectAttemptId] = useState<string | null>(null);
  const [liveInsightEvents, setLiveInsightEvents] = useState<InstantProctorEventRow[]>([]);
  const [liveInsightLoading, setLiveInsightLoading] = useState(false);

  const selectedCo = outcomes.find((o) => o.id === coId) ?? outcomes[0] ?? null;
  const getSlotCo = (slot: number) => {
    const id = questionCount > 1 ? (slotCoIds[slot - 1] ?? coId) : coId;
    return outcomes.find((o) => o.id === id) ?? selectedCo;
  };
  const studentMap = new Map(studentProfiles.map((p) => [p.id, p]));
  const targetStrength =
    scopeType === 'class'
      ? enrollments.length
      : scopeType === 'batch'
        ? enrollments.filter((e) => targetBatchIds.includes(e.batch_id)).length
        : targetStudentIds.length;
  const perBucketTarget = Math.max(
    questionCount,
    Math.ceil(Math.ceil(Math.max(1, targetStrength) * 0.5) / questionCount),
  );
  const bucketTarget = perBucketTarget * questionCount;
  const approveTarget = Math.max(questionCount, Math.ceil(Math.max(1, targetStrength) * 0.5));
  const approvedQuestions = questions.filter((q) => q.approved);
  const allSlotsHaveApproved = Array.from({ length: questionCount }, (_, idx) =>
    approvedQuestions.some((q) => q.slot === idx + 1),
  ).every(Boolean);
  const computedQuestionDurations = Array.from({ length: questionCount }, (_, idx) =>
    sameDurationPerQ
      ? Math.max(1, Math.round(totalDurationMinutes / Math.max(1, questionCount)))
      : Math.max(1, Number(slotDurations[idx] ?? 30)),
  );
  const computedTotalDuration = sameDurationPerQ
    ? Math.max(1, totalDurationMinutes)
    : computedQuestionDurations.reduce((a, b) => a + b, 0);
  const computedTotalMarks = Number(
    (
      (pretestCount > 0 ? pretestMarks : 0) +
      questionCount * (visibleMarks + hiddenMarks) +
      (posttestCount > 0 ? posttestMarks : 0) +
      vivaMarks
    ).toFixed(2),
  );

  const scheduledBlueprints: ScheduledExamBlueprint[] = (() => {
    const sched = course.session_plan_schedule;
    const list: ScheduledExamBlueprint[] = [];
    for (const w of sched?.fa_windows ?? []) {
      list.push({
        key: w.fa_label,
        label: `${w.fa_label} (${w.co_code})`,
        marks: w.marks,
        coId: w.co_id,
        coCode: w.co_code,
        scheduledDate: w.scheduled_date,
        vivaMarks: 0,
      });
    }
    if (sched?.model_date) {
      list.push({
        key: 'MODEL',
        label: 'Model Exam',
        marks: course.marking_scheme?.model_marks ?? 10,
        coId: outcomes[0]?.id ?? '',
        coCode: outcomes.map((o) => o.code).join(', ') || 'All COs',
        scheduledDate: sched.model_date,
        vivaMarks: 0,
      });
    }
    if (sched?.endsem_date) {
      const testM = course.marking_scheme?.endsem_test_marks ?? 20;
      const vivaM = course.marking_scheme?.endsem_viva_marks ?? 10;
      list.push({
        key: 'ENDSEM',
        label: 'End-Semester Exam',
        marks: testM + vivaM,
        coId: outcomes[0]?.id ?? '',
        coCode: outcomes.map((o) => o.code).join(', ') || 'All COs',
        scheduledDate: sched.endsem_date,
        vivaMarks: vivaM,
      });
    }
    return list;
  })();

  function openScheduledBlueprint(bp: ScheduledExamBlueprint) {
    const existing = tests.find((t) => t.scheduled_exam_key === bp.key);
    if (existing) {
      setSelectedTestId(existing.id);
      setDetailTab('monitor');
      setViewMode('detail');
      return;
    }
    const codingMarks = Math.max(1, bp.marks - bp.vivaMarks);
    const qCnt = bp.key === 'ENDSEM' && codingMarks >= 20 ? 2 : 1;
    const perQ = codingMarks / qCnt;
    const visM = Math.floor(perQ * 0.4);
    const hidM = Number((perQ - visM).toFixed(2));
    setScheduledExamCtx(bp);
    setTopic(bp.label);
    setCoId(bp.coId || (outcomes[0]?.id ?? ''));
    setQuestionCount(qCnt);
    setVisibleMarks(visM);
    setHiddenMarks(hidM);
    setVivaMarks(bp.vivaMarks);
    setPretestCount(0);
    setPosttestCount(0);
    setActivateNow(false);
    setScheduledAt(bp.scheduledDate ? `${bp.scheduledDate}T10:00` : '');
    setQuestions([]);
    setViewMode('create');
  }

  const fetchTests = useCallback(async () => {
    const { data: tRows } = await supabase
      .from('instant_tests')
      .select('*')
      .eq('course_id', course.id)
      .order('created_at', { ascending: false });
    const typedTests = (tRows ?? []) as InstantTestRow[];
    const grouped: Record<string, InstantAttemptRow[]> = {};
    const groupedParts: Record<string, InstantParticipantRow[]> = {};

    if (typedTests.length > 0) {
      const ids = typedTests.map((t) => t.id);
      const [aRes, pRes] = await Promise.all([
        supabase
          .from('instant_test_attempts')
          .select('*')
          .in('test_id', ids)
          .order('prn', { ascending: true }),
        supabase
          .from('instant_test_participants')
          .select('*')
          .in('test_id', ids),
      ]);

      for (const a of (aRes.data ?? []) as InstantAttemptRow[]) {
        if (!grouped[a.test_id]) grouped[a.test_id] = [];
        grouped[a.test_id]!.push(a);
      }
      for (const p of (pRes.data ?? []) as InstantParticipantRow[]) {
        if (!groupedParts[p.test_id]) groupedParts[p.test_id] = [];
        groupedParts[p.test_id]!.push(p);
      }
    }
    return { typedTests, grouped, groupedParts };
  }, [course.id]);

  const reloadAll = useCallback(async () => {
    const res = await fetchTests();
    setTests(res.typedTests);
    setAttemptsByTest(res.grouped);
    setParticipantsByTest(res.groupedParts);
  }, [fetchTests]);

  useEffect(() => {
    let cancelled = false;
    void fetchTests().then((res) => {
      if (cancelled) return;
      setTests(res.typedTests);
      setAttemptsByTest(res.grouped);
      setParticipantsByTest(res.groupedParts);
    });
    return () => {
      cancelled = true;
    };
  }, [fetchTests]);

  function toggleLang(id: string) {
    setLangs((prev) =>
      prev.includes(id) ? (prev.length > 1 ? prev.filter((l) => l !== id) : prev) : [...prev, id],
    );
  }

  function syncPretestSlots(nextCount: number) {
    setPretestCount(nextCount);
    if (nextCount === 0) {
      setPretestMarks(0);
      setPretestQuestions([]);
      return;
    }
    setPretestQuestions((prev) => {
      const next = [...prev];
      while (next.length < nextCount) {
        const idx = next.length + 1;
        next.push({
          id: `pre_${idx}`,
          stem: '',
          options: ['', '', '', ''],
          correct_index: 0,
        });
      }
      return next.slice(0, nextCount);
    });
  }

  async function generateAiBuckets(regenerateBalanceOnly = false) {
    if (!topic.trim()) {
      onNotify('Enter a topic before generating question buckets.', false);
      return;
    }
    if (visibleCount < 1 || hiddenCount < 1) {
      onNotify('At least 1 visible and 1 hidden test case are required.', false);
      return;
    }
    const existing = regenerateBalanceOnly ? [...questions] : [];
    const slotNeeds = Array.from({ length: questionCount }, (_, idx) => {
      const s = idx + 1;
      const inSlot = regenerateBalanceOnly ? existing.filter((q) => q.slot === s).length : 0;
      return Math.max(0, perBucketTarget - inSlot);
    });
    const needTotal = slotNeeds.reduce((a, b) => a + b, 0);
    if (needTotal <= 0) {
      onNotify(`All ${questionCount} buckets already have ${perBucketTarget} questions each.`, true);
      return;
    }

    setBusy(true);
    const perQMarks = Number((visibleMarks + hiddenMarks).toFixed(2));
    const allBuilt: InstantQuestionDraft[] = [...existing];
    const avoidTitles: string[] = existing.map((q) => q.title);

    try {
      let chunkCalls = 0;
      for (let slot = 1; slot <= questionCount; slot++) {
        const slotTarget = slotNeeds[slot - 1] ?? 0;
        if (slotTarget <= 0) continue;
        const slotDiff = questionCount > 1 ? (slotDifficulties[slot - 1] ?? difficulty) : difficulty;
        let slotBuilt = 0;

        while (slotBuilt < slotTarget) {
          if (chunkCalls > 0) {
            await new Promise((r) => setTimeout(r, 1200));
          }
          chunkCalls += 1;
          const chunk = Math.min(3, slotTarget - slotBuilt);
          setGenProgress(
            `Generating AI questions for Q${slot} (${allBuilt.length}/${bucketTarget} total)…`,
          );

          let res: {
            questions: Array<{
              title: string;
              statement: string;
              input_spec: string;
              output_spec: string;
              constraints: string;
              sample_input: string;
              sample_output: string;
              difficulty: 'easy' | 'medium' | 'hard';
              visible_tests: InstantTestCase[];
              hidden_tests: InstantTestCase[];
              references?: Record<string, string>;
            }>;
          } | null = null;

          for (let retry = 0; retry < 3; retry++) {
            try {
              res = await fn<{
                questions: Array<{
                  title: string;
                  statement: string;
                  input_spec: string;
                  output_spec: string;
                  constraints: string;
                  sample_input: string;
                  sample_output: string;
                  difficulty: 'easy' | 'medium' | 'hard';
                  visible_tests: InstantTestCase[];
                  hidden_tests: InstantTestCase[];
                  references?: Record<string, string>;
                }>;
              }>('ai-generate', {
                kind: 'instant_test_bucket',
                course_id: course.id,
                topic: topic.trim(),
                slot,
                bucket_size: chunk,
                difficulty: slotDiff,
                co_code: getSlotCo(slot)?.code ?? 'CO1',
                visible_count: visibleCount,
                hidden_count: hiddenCount,
                allowed_langs: langs,
                avoid_titles: avoidTitles,
              });
              break;
            } catch (callErr) {
              const msg = callErr instanceof Error ? callErr.message : String(callErr);
              if (msg.includes('429') && retry < 2) {
                const waitSec = 6 * (retry + 1);
                setGenProgress(`AI rate limited — waiting ${waitSec}s before retrying Q${slot} (${allBuilt.length}/${bucketTarget})…`);
                await new Promise((r) => setTimeout(r, waitSec * 1000));
                continue;
              }
              throw callErr;
            }
          }
          if (!res) break;

          const currentSlotCount = allBuilt.filter((q) => q.slot === slot).length;
          for (let vi = 0; vi < res.questions.length; vi++) {
            const item = res.questions[vi]!;
            avoidTitles.push(item.title);
            const vNum = currentSlotCount + vi + 1;
            allBuilt.push({
              id: `s${slot}_v${vNum}_${Date.now()}_${vi}`,
              slot,
              variant: vNum,
              title: item.title,
              statement: item.statement,
              input_spec: item.input_spec,
              output_spec: item.output_spec,
              constraints: item.constraints,
              sample_input: item.sample_input,
              sample_output: item.sample_output,
              difficulty: item.difficulty,
              marks: perQMarks,
              co_code: getSlotCo(slot)?.code ?? 'CO1',
              visible_marks: visibleMarks,
              hidden_marks: hiddenMarks,
              visible_tests: item.visible_tests,
              hidden_tests: item.hidden_tests,
              references: item.references ?? {},
              validated: false,
              approved: false,
            });
          }
          slotBuilt += res.questions.length;
          if (res.questions.length === 0) break;
        }
      }
      setQuestions(allBuilt);
      setActiveSlot(1);
      setActiveVariant(allBuilt.find((q) => q.slot === 1)?.variant ?? 1);
      onNotify(`Bucket updated: ${allBuilt.length}/${bucketTarget} questions (validate & approve to publish).`, true);
    } catch (err) {
      if (allBuilt.length > existing.length) {
        setQuestions(allBuilt);
        setActiveSlot(1);
        setActiveVariant(allBuilt.find((q) => q.slot === 1)?.variant ?? 1);
      }
      onNotify(errorMessage(err), false);
    } finally {
      setGenProgress('');
      setBusy(false);
    }
  }

  function addManualQuestion() {
    const perQMarks = Number((visibleMarks + hiddenMarks).toFixed(2));
    const slotCount = questions.filter((q) => q.slot === activeSlot).length;
    const nextVar = slotCount + 1;
    const diff = questionCount > 1 ? (slotDifficulties[activeSlot - 1] ?? difficulty) : difficulty;
    const q: InstantQuestionDraft = {
      id: `s${activeSlot}_m${nextVar}_${Date.now()}`,
      slot: activeSlot,
      variant: nextVar,
      title: `Manual Q${activeSlot}.${nextVar}`,
      statement: '',
      input_spec: '',
      output_spec: '',
      constraints: '',
      sample_input: '',
      sample_output: '',
      difficulty: diff === 'mixed' ? 'medium' : diff,
      marks: perQMarks,
      co_code: getSlotCo(activeSlot)?.code ?? 'CO1',
      visible_marks: visibleMarks,
      hidden_marks: hiddenMarks,
      visible_tests: Array.from({ length: visibleCount }, () => ({ input: '', expected: '' })),
      hidden_tests: Array.from({ length: hiddenCount }, () => ({ input: '', expected: '' })),
      references: {},
      validated: false,
      approved: false,
    };
    setQuestions((prev) => [...prev, q]);
    setActiveVariant(nextVar);
  }

  function parseCsvRows(text: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let cell = '';
    let inQuotes = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]!;
      if (inQuotes) {
        if (ch === '"' && text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          cell += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(cell);
        cell = '';
      } else if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && text[i + 1] === '\n') i += 1;
        row.push(cell);
        if (row.some((c) => c.trim() !== '')) rows.push(row);
        row = [];
        cell = '';
      } else {
        cell += ch;
      }
    }
    row.push(cell);
    if (row.some((c) => c.trim() !== '')) rows.push(row);
    return rows;
  }

  function downloadExcelTemplate(targetSlot?: number) {
    const slotNum = targetSlot ?? activeSlot;
    const primaryLang = langs[0] ?? 'c';
    const headers = [
      'slot',
      'title',
      'statement',
      'difficulty',
      'co_code',
      'visible_input_1',
      'visible_expected_1',
      'hidden_input_1',
      'hidden_expected_1',
      `code_${primaryLang}`,
    ];
    const diff = questionCount > 1 ? (slotDifficulties[slotNum - 1] ?? difficulty) : difficulty;
    const sample = [
      String(slotNum),
      `Q${slotNum} Sample: Sum of Two Numbers`,
      'Given two integers A and B, print their sum.',
      diff === 'mixed' ? 'medium' : diff,
      getSlotCo(slotNum)?.code ?? 'CO1',
      '3 5',
      '8',
      '10 25',
      '35',
      primaryLang === 'python'
        ? 'a, b = map(int, input().split())\nprint(a + b)'
        : '#include <stdio.h>\nint main(){int a,b;if(scanf("%d %d",&a,&b)==2)printf("%d",a+b);return 0;}',
    ];
    const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const csv = `${headers.map(esc).join(',')}\n${sample.map(esc).join(',')}\n`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = targetSlot ? `q${slotNum}_bucket_sample.csv` : 'instant_questions_template.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleUploadQuestions(file: File | null, targetSlot?: number) {
    if (!file) return;
    try {
      const perQMarks = Number((visibleMarks + hiddenMarks).toFixed(2));
      const lowerName = file.name.toLowerCase();
      let rawRows: Array<Array<unknown>> = [];

      if (lowerName.endsWith('.csv')) {
        rawRows = parseCsvRows(await file.text());
      } else {
        const { readSheet } = await import('read-excel-file/browser');
        rawRows = await readSheet(file);
      }

      if (rawRows.length < 2) {
        onNotify('Excel/CSV must have a header row and at least 1 question row.', false);
        return;
      }

      const headers = rawRows[0]!.map((h) => String(h ?? '').trim().toLowerCase().replace(/\s+/g, '_'));
      const dataRows = rawRows.slice(1).filter((r) => r.some((c) => String(c ?? '').trim() !== ''));
      if (dataRows.length === 0) {
        onNotify('No question rows found in the uploaded file.', false);
        return;
      }

      const getVal = (row: Array<unknown>, ...keys: string[]) => {
        for (const k of keys) {
          const idx = headers.indexOf(k);
          if (idx >= 0) {
            const v = String(row.at(idx) ?? '').trim();
            if (v !== '') return v;
          }
        }
        return '';
      };

      const built: InstantQuestionDraft[] = dataRows.map((row, idx) => {
        const slotRaw = Number(getVal(row, 'slot', 'q_no', 'question_no'));
        const slot = targetSlot
          ? targetSlot
          : Number.isInteger(slotRaw) && slotRaw >= 1 && slotRaw <= questionCount
            ? slotRaw
            : (idx % questionCount) + 1;
        const vNum = questions.filter((q) => q.slot === slot).length + idx + 1;

        const visible: InstantTestCase[] = [];
        for (let t = 1; t <= 10; t++) {
          const inp = getVal(row, `visible_input_${t}`, ...(t === 1 ? ['visible_input'] : []));
          const exp = getVal(row, `visible_expected_${t}`, `visible_output_${t}`, ...(t === 1 ? ['visible_expected', 'visible_output'] : []));
          if (inp || exp) visible.push({ input: inp, expected: exp });
        }
        const hidden: InstantTestCase[] = [];
        for (let t = 1; t <= 10; t++) {
          const inp = getVal(row, `hidden_input_${t}`, ...(t === 1 ? ['hidden_input'] : []));
          const exp = getVal(row, `hidden_expected_${t}`, `hidden_output_${t}`, ...(t === 1 ? ['hidden_expected', 'hidden_output'] : []));
          if (inp || exp) hidden.push({ input: inp, expected: exp });
        }

        const references: Record<string, string> = {};
        const genericCode = getVal(row, 'code', 'reference_code', 'solution');
        for (const l of langs) {
          const langCode = getVal(row, `code_${l}`, `reference_${l}`, l);
          if (langCode) references[l] = langCode;
          else if (genericCode && l === (langs[0] ?? 'c')) references[l] = genericCode;
        }

        const rawDiff = getVal(row, 'difficulty').toLowerCase();
        const diff: 'easy' | 'medium' | 'hard' =
          rawDiff === 'easy' || rawDiff === 'hard' ? rawDiff : 'medium';

        return {
          id: `up_${slot}_${vNum}_${Date.now()}_${idx}`,
          slot,
          variant: vNum,
          title: getVal(row, 'title', 'question_title') || `Uploaded Q${idx + 1}`,
          statement: getVal(row, 'statement', 'problem_statement', 'description'),
          input_spec: getVal(row, 'input_spec'),
          output_spec: getVal(row, 'output_spec'),
          constraints: getVal(row, 'constraints'),
          sample_input: visible[0]?.input ?? getVal(row, 'sample_input'),
          sample_output: visible[0]?.expected ?? getVal(row, 'sample_output'),
          difficulty: diff,
          marks: perQMarks,
          co_code: getVal(row, 'co_code', 'co') || (getSlotCo(slot)?.code ?? 'CO1'),
          visible_marks: visibleMarks,
          hidden_marks: hiddenMarks,
          visible_tests: visible.length >= 1 ? visible : [{ input: '1', expected: '1' }],
          hidden_tests: hidden.length >= 1 ? hidden : [{ input: '2', expected: '2' }],
          references,
          validated: false,
          approved: false,
        };
      });

      setQuestions((prev) => [...prev, ...built]);
      onNotify(`Uploaded ${built.length} question(s) from Excel/CSV. Validate & approve before publishing.`, true);
    } catch {
      onNotify('Could not read Excel/CSV file. Use the template format (.xlsx or .csv).', false);
    }
  }

  async function validateQuestionDraft(qId: string) {
    const q = questions.find((x) => x.id === qId);
    if (!q) return;
    if (!q.title.trim() || !q.statement.trim() || q.visible_tests.length < 1 || q.hidden_tests.length < 1) {
      onNotify('Question needs title, statement, and at least 1 visible + 1 hidden test case to validate.', false);
      return;
    }
    if (q.visible_tests.some((t) => !t.expected.trim()) || q.hidden_tests.some((t) => !t.expected.trim())) {
      onNotify('All visible and hidden test cases must have expected output.', false);
      return;
    }
    const refs = q.references ?? {};
    const missingLangs = langs.filter((l) => !refs[l]?.trim());
    if (missingLangs.length > 0) {
      onNotify(`Reference solution code is required for: ${missingLangs.join(', ')}`, false);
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
      setQuestions((prev) =>
        prev.map((x) =>
          x.id === qId
            ? { ...x, validated: res.valid, validation_note: res.validation_note, approved: res.valid ? x.approved : false }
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

  function approveQuestionDraft(qId: string) {
    const q = questions.find((x) => x.id === qId);
    if (!q?.validated) {
      onNotify('Validate the question first before approving.', false);
      return;
    }
    setQuestions((prev) => prev.map((x) => (x.id === qId ? { ...x, approved: true } : x)));

    const slotQs = questions
      .filter((x) => x.slot === q.slot && x.id !== qId)
      .sort((a, b) => a.variant - b.variant);
    const nextInSlot =
      slotQs.find((x) => x.variant > q.variant && !x.approved) ??
      slotQs.find((x) => !x.approved) ??
      slotQs.find((x) => x.variant > q.variant);
    if (nextInSlot) {
      setActiveVariant(nextInSlot.variant);
      return;
    }
    const nextOtherSlot = questions
      .filter((x) => x.slot !== q.slot && !x.approved)
      .sort((a, b) => a.slot - b.slot || a.variant - b.variant)[0];
    if (nextOtherSlot) {
      setActiveSlot(nextOtherSlot.slot);
      setActiveVariant(nextOtherSlot.variant);
    }
  }

  function discardQuestionDraft(qId: string) {
    setQuestions((prev) => prev.filter((x) => x.id !== qId));
  }

  async function publishTest(e: FormEvent) {
    e.preventDefault();
    if (!markMatrixApproved) {
      onNotify('Approve the Mark Allocation Matrix before publishing.', false);
      return;
    }
    if (!topic.trim() || approvedQuestions.length < approveTarget || !allSlotsHaveApproved) {
      onNotify(`Validate and approve at least 1 question from every bucket (${approveTarget} total) before saving.`, false);
      return;
    }
    if (visibleCount < 1 || hiddenCount < 1 || approvedQuestions.some((q) => q.visible_tests.length < 1 || q.hidden_tests.length < 1)) {
      onNotify('Every approved question must have at least 1 visible and 1 hidden test case.', false);
      return;
    }
    if (computedTotalMarks <= 0) {
      onNotify('Total marks must be greater than 0.', false);
      return;
    }
    if (scopeType === 'batch' && targetBatchIds.length === 0) {
      onNotify('Select at least one batch.', false);
      return;
    }
    if (scopeType === 'students' && targetStudentIds.length === 0) {
      onNotify('Select at least one student.', false);
      return;
    }
    if (pretestCount > 0 && pretestQuestions.some((pq) => !pq.stem.trim() || pq.options.some((o) => !o.trim()))) {
      onNotify('Fill in all pre-test MCQ stems and options.', false);
      return;
    }

    setBusy(true);
    try {
      const res = await rpc<{ id: string; test_code?: string; status?: string }>('faculty_create_instant_test', {
        p_course_id: course.id,
        p_topic: topic.trim(),
        p_total_marks: computedTotalMarks,
        p_question_count: questionCount,
        p_difficulty: difficulty,
        p_co_id: selectedCo?.id ?? null,
        p_co_code: selectedCo?.code ?? '',
        p_visible_count: visibleCount,
        p_hidden_count: hiddenCount,
        p_visible_marks: visibleMarks,
        p_hidden_marks: hiddenMarks,
        p_allowed_langs: langs,
        p_questions: approvedQuestions,
        p_scope_type: scopeType,
        p_target_batch_ids: targetBatchIds,
        p_target_student_ids: targetStudentIds,
        p_scheduled_at: scheduledAt ? new Date(scheduledAt).toISOString() : null,
        p_activate_now: activateNow,
        p_pretest_count: pretestCount,
        p_pretest_difficulty: pretestDifficulty,
        p_pretest_marks: pretestCount > 0 ? pretestMarks : 0,
        p_pretest_questions: pretestCount > 0 ? pretestQuestions : [],
        p_viva_marks: vivaMarks,
        p_posttest_count: posttestCount,
        p_posttest_difficulty: posttestDifficulty,
        p_posttest_marks: posttestCount > 0 ? posttestMarks : 0,
        p_mark_matrix_approved: markMatrixApproved,
        p_same_duration_per_q: sameDurationPerQ,
        p_total_duration_minutes: computedTotalDuration,
        p_question_durations: computedQuestionDurations,
        p_is_scheduled_exam: Boolean(scheduledExamCtx),
        p_scheduled_exam_key: scheduledExamCtx?.key ?? null,
      });
      await rpc('faculty_set_proctor_config', {
        p_assessment_type: 'instant',
        p_assessment_id: res.id,
        p_level: proctorLevel,
        p_camera: proctorLevel === 3 ? true : proctorLevel === 2 ? proctorCamera : false,
        p_microphone: proctorLevel === 3 ? true : proctorLevel === 2 ? proctorMic : false,
        p_reason: '',
      });
      onNotify(
        activateNow
          ? `Instant coding test activated! Code ${res.test_code ?? ''} · Students notified.`
          : `Instant coding test scheduled! Code ${res.test_code ?? ''} · Confirm attendance on exam day to activate.`,
        true,
      );
      const targetUserIds =
        scopeType === 'class'
          ? enrollments.map((en) => en.student_id)
          : scopeType === 'batch'
            ? enrollments.filter((en) => targetBatchIds.includes(en.batch_id)).map((en) => en.student_id)
            : targetStudentIds;
      dispatchCriticalAlert(
        targetUserIds,
        `Instant coding test: ${topic.trim()}`,
        `Code ${res.test_code ?? ''} · ${activateNow ? 'Live now' : 'Scheduled'}`,
        `/app/student/instant/${res.id}`,
      );
      setTopic('');
      setQuestions([]);
      setScheduledAt('');
      setScheduledExamCtx(null);
      setSelectedTestId(res.id);
      setViewMode('detail');
      setDetailTab('monitor');
      await reloadAll();
    } catch (err) {
      onNotify(errorMessage(err), false);
    } finally {
      setBusy(false);
    }
  }

  function dispatchCriticalAlert(userIds: string[], title: string, body: string, url: string) {
    const uniqueIds = Array.from(new Set(userIds.filter(Boolean)));
    if (uniqueIds.length === 0) return;
    void fn('send-whatsapp', {
      kind: 'critical_notification',
      userIds: uniqueIds,
      title,
      body,
      link: url,
    }).catch(() => null);
    void fn('send-push', {
      action: 'notify',
      userIds: uniqueIds,
      title,
      body,
      url,
    }).catch(() => null);
  }

  async function confirmAttendanceAndActivate() {
    if (!attendanceTest) return;
    setBusy(true);
    try {
      await rpc('faculty_confirm_attendance_and_activate', {
        p_test_id: attendanceTest.id,
        p_present_student_ids: presentIds,
      });
      dispatchCriticalAlert(
        presentIds,
        `Instant coding test live: ${attendanceTest.topic}`,
        `Code ${attendanceTest.test_code} · Open XeIO to start.`,
        `/app/student/instant/${attendanceTest.id}`,
      );
      onNotify(`Confirmed attendance (${presentIds.length} present) and activated ${attendanceTest.topic}.`, true);
      setAttendanceTest(null);
      await reloadAll();
    } catch (err) {
      onNotify(errorMessage(err), false);
    } finally {
      setBusy(false);
    }
  }

  async function addStudentsToTest() {
    if (!addStudentTest || addStudentIds.length === 0) return;
    setBusy(true);
    try {
      const count = await rpc<number>('faculty_add_instant_test_students', {
        p_test_id: addStudentTest.id,
        p_student_ids: addStudentIds,
      });
      onNotify(`Added ${count} student(s) to ${addStudentTest.topic}.`, true);
      setAddStudentTest(null);
      setAddStudentIds([]);
      await reloadAll();
    } catch (err) {
      onNotify(errorMessage(err), false);
    } finally {
      setBusy(false);
    }
  }

  async function saveInspectGrade(e: FormEvent) {
    e.preventDefault();
    if (!inspectCtx) return;
    const { test, attempt } = inspectCtx;
    const overrideNum = gradeOverride.trim() === '' ? null : Number(gradeOverride);
    if (overrideNum !== null) {
      if (Number.isNaN(overrideNum) || overrideNum < 0) {
        onNotify('Override mark must be 0 or higher.', false);
        return;
      }
      if (overrideNum > attempt.coding_score) {
        onNotify('Override marks cannot increase obtained coding marks — only decrease is allowed.', false);
        return;
      }
    }
    const vivaNum = Number(gradeViva || 0);
    if (Number.isNaN(vivaNum) || vivaNum < 0 || vivaNum > test.viva_marks) {
      onNotify(`Viva marks must be between 0 and ${test.viva_marks}.`, false);
      return;
    }
    setBusy(true);
    try {
      await rpc('faculty_inspect_and_grade_instant_attempt', {
        p_attempt_id: attempt.id,
        p_approve_code: gradeApprove,
        p_override_coding_score: overrideNum,
        p_override_reason: gradeReason.trim(),
        p_viva_score: vivaNum,
      });
      onNotify(`Saved grading for ${attempt.prn} (${attempt.student_name}).`, true);
      setInspectCtx(null);
      await reloadAll();
    } catch (err) {
      onNotify(errorMessage(err), false);
    } finally {
      setBusy(false);
    }
  }

  async function saveInlineStudentGrade(attempt: InstantAttemptRow, approveCode: boolean) {
    const rawOv = inlineOverrides[attempt.id] ?? (attempt.coding_override_score !== null ? String(attempt.coding_override_score) : '');
    const overrideNum = rawOv.trim() === '' ? null : Number(rawOv);
    if (overrideNum !== null) {
      if (Number.isNaN(overrideNum) || overrideNum < 0) {
        onNotify('Override mark must be 0 or higher.', false);
        return;
      }
      if (overrideNum > attempt.coding_score) {
        onNotify('Override marks cannot increase obtained coding marks — only decrease is allowed.', false);
        return;
      }
    }
    const reason = (inlineReasons[attempt.id] ?? attempt.override_reason ?? '').trim();
    setBusy(true);
    try {
      await rpc('faculty_inspect_and_grade_instant_attempt', {
        p_attempt_id: attempt.id,
        p_approve_code: approveCode,
        p_override_coding_score: overrideNum,
        p_override_reason: reason,
        p_viva_score: Number(attempt.viva_score ?? 0),
      });
      onNotify(
        approveCode
          ? `Approved marks for ${attempt.prn} (${attempt.student_name}).`
          : `Saved override marks for ${attempt.prn} (${attempt.student_name}).`,
        true,
      );
      await reloadAll();
    } catch (err) {
      onNotify(errorMessage(err), false);
    } finally {
      setBusy(false);
    }
  }

  async function reviewJoinRequest(testId: string, studentId: string, approve: boolean) {
    setBusy(true);
    try {
      await rpc('faculty_review_instant_join_request', {
        p_test_id: testId,
        p_student_id: studentId,
        p_approve: approve,
      });
      onNotify(approve ? 'Student approved and admitted to the test.' : 'Join request declined.', true);
      await reloadAll();
    } catch (err) {
      onNotify(errorMessage(err), false);
    } finally {
      setBusy(false);
    }
  }

  async function finalizeMarks(test: InstantTestRow) {
    if (!window.confirm(`Submit & approve final marks for "${test.topic}"?`)) return;
    setBusy(true);
    try {
      await rpc('faculty_finalize_instant_test_marks', { p_test_id: test.id });
      onNotify(`Marks submitted and approved for ${test.topic}.`, true);
      await reloadAll();
    } catch (err) {
      onNotify(errorMessage(err), false);
    } finally {
      setBusy(false);
    }
  }

  function openEditScheduledTest(t: InstantTestRow) {
    setEditScheduledTest(t);
    setEditTopic(t.topic);
    if (t.scheduled_at) {
      const d = new Date(t.scheduled_at);
      const localIso = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
      setEditScheduledAt(localIso);
    } else {
      setEditScheduledAt('');
    }
    setEditDuration(t.total_duration_minutes ?? 60);
    setEditIsScheduledExam(Boolean(t.is_scheduled_exam));
    setEditScheduledExamKey(t.scheduled_exam_key ?? '');
  }

  async function saveEditScheduledTest(e: FormEvent) {
    e.preventDefault();
    if (!editScheduledTest) return;
    if (!editTopic.trim()) {
      onNotify('Topic is required.', false);
      return;
    }
    setBusy(true);
    try {
      await rpc('faculty_update_scheduled_instant_test', {
        p_test_id: editScheduledTest.id,
        p_topic: editTopic.trim(),
        p_scheduled_at: editScheduledAt ? new Date(editScheduledAt).toISOString() : null,
        p_total_duration_minutes: Math.max(1, editDuration),
        p_is_scheduled_exam: editIsScheduledExam,
        p_scheduled_exam_key: editIsScheduledExam ? editScheduledExamKey.trim() || null : null,
      });
      const targetUserIds = (participantsByTest[editScheduledTest.id] ?? []).map((p) => p.student_id);
      if (targetUserIds.length > 0) {
        dispatchCriticalAlert(
          targetUserIds,
          `Coding test updated: ${editTopic.trim()}`,
          `Code ${editScheduledTest.test_code} · ${editScheduledAt ? formatDateTimeIst(new Date(editScheduledAt).toISOString()) : 'Scheduled'} · ${Math.max(1, editDuration)} min`,
          '/app/student/instant',
        );
      }
      onNotify(`Updated "${editTopic.trim()}" and notified participating students.`, true);
      setEditScheduledTest(null);
      await reloadAll();
    } catch (err) {
      onNotify(errorMessage(err), false);
    } finally {
      setBusy(false);
    }
  }

  async function allowContinueAttempt(attemptId: string, prn: string) {
    const reason = window.prompt(`Reason to allow ${prn} to continue from saved progress:`, 'Allowed to continue after review');
    if (reason === null) return;
    setBusy(true);
    try {
      await rpc<number>('faculty_allow_continue_instant_attempt', {
        p_attempt_id: attemptId,
        p_reason: reason.trim(),
      });
      onNotify(`${prn} unlocked and allowed to continue from saved progress.`, true);
      await reloadAll();
    } catch (err) {
      onNotify(errorMessage(err), false);
    } finally {
      setBusy(false);
    }
  }

  async function markCheatingAndTerminate(attemptId: string, prn: string) {
    const reason = window.prompt(`Enter cheating / misconduct reason to terminate ${prn}'s test:`);
    if (!reason || !reason.trim()) return;
    setBusy(true);
    try {
      await rpc('faculty_mark_cheating_and_terminate', {
        p_attempt_id: attemptId,
        p_reason: reason.trim(),
      });
      onNotify(`Terminated ${prn}'s attempt and recorded misconduct.`, true);
      await reloadAll();
    } catch (err) {
      onNotify(errorMessage(err), false);
    } finally {
      setBusy(false);
    }
  }

  async function toggleTestActive(test: InstantTestRow) {
    setBusy(true);
    try {
      await rpc('faculty_toggle_instant_test', {
        p_test_id: test.id,
        p_active: !test.active,
      });
      await reloadAll();
    } catch (err) {
      onNotify(errorMessage(err), false);
    } finally {
      setBusy(false);
    }
  }

  function openReopenModal(test: InstantTestRow) {
    setReopenSourceTest(test);
    const defaultScope: 'class' | 'batch' | 'students' =
      test.scope_type === 'students' ? 'students' : test.scope_type === 'class' ? 'class' : 'batch';
    setReopenScope(defaultScope);
    const srcBatches = (test.target_batch_ids ?? []).filter((id) => batches.some((b) => b.id === id));
    setReopenBatchIds(srcBatches.length > 0 ? srcBatches : batches[0] ? [batches[0].id] : []);
    setReopenStudentIds([]);
    setReopenStudentSearch('');
    setReopenActivateNow(true);
    setReopenScheduledAt('');
  }

  async function submitReopenAsNew(e: FormEvent) {
    e.preventDefault();
    if (!reopenSourceTest) return;
    if (reopenScope === 'batch' && reopenBatchIds.length === 0) {
      onNotify('Select at least one batch.', false);
      return;
    }
    if (reopenScope === 'students' && reopenStudentIds.length === 0) {
      onNotify('Select at least one student.', false);
      return;
    }
    if (!reopenActivateNow && !reopenScheduledAt) {
      onNotify('Pick a scheduled date and time, or check Activate immediately.', false);
      return;
    }

    setBusy(true);
    try {
      const res = await rpc<{ id: string; test_code: string; status: string }>(
        'faculty_reopen_instant_test_as_new',
        {
          p_source_test_id: reopenSourceTest.id,
          p_scope_type: reopenScope,
          p_target_batch_ids: reopenScope === 'batch' ? reopenBatchIds : [],
          p_target_student_ids: reopenScope === 'students' ? reopenStudentIds : [],
          p_scheduled_at: !reopenActivateNow && reopenScheduledAt ? new Date(reopenScheduledAt).toISOString() : null,
          p_activate_now: reopenActivateNow,
        },
      );
      setReopenSourceTest(null);
      await reloadAll();
      setSelectedTestId(res.id);
      setDetailTab('monitor');
      setViewMode('detail');
      const targetUserIds =
        reopenScope === 'class'
          ? enrollments.map((en) => en.student_id)
          : reopenScope === 'batch'
            ? enrollments.filter((en) => reopenBatchIds.includes(en.batch_id)).map((en) => en.student_id)
            : reopenStudentIds;
      dispatchCriticalAlert(
        targetUserIds,
        `Instant coding test: ${reopenSourceTest.topic}`,
        `Code ${res.test_code} · ${reopenActivateNow ? 'Live now' : 'Scheduled'}`,
        `/app/student/instant/${res.id}`,
      );
      onNotify(
        `Reopened as a new test (Code: ${res.test_code}). Original test & reports remain untouched.`,
        true,
      );
    } catch (err) {
      onNotify(errorMessage(err), false);
    } finally {
      setBusy(false);
    }
  }

  const selectedTest = tests.find((t) => t.id === selectedTestId) ?? null;

  useEffect(() => {
    if (viewMode !== 'detail' || !selectedTest) return;
    const attIds = (attemptsByTest[selectedTest.id] ?? []).map((a) => a.id);
    let alive = true;
    const pullEvents = async () => {
      if (attIds.length === 0) {
        if (alive) setProctorEvents([]);
        return;
      }
      const { data } = await supabase
        .from('proctor_events')
        .select('id, instant_attempt_id, rule_id, level, detail, duration_sec, at')
        .in('instant_attempt_id', attIds)
        .order('at', { ascending: false })
        .limit(100);
      if (alive && data) setProctorEvents(data as InstantProctorEventRow[]);
    };
    const initTimer = window.setTimeout(() => void pullEvents(), 0);
    const timer = selectedTest.status === 'active'
      ? window.setInterval(() => {
          void pullEvents();
          void reloadAll();
        }, 15_000)
      : null;
    return () => {
      alive = false;
      window.clearTimeout(initTimer);
      if (timer !== null) window.clearInterval(timer);
    };
  }, [viewMode, selectedTest, attemptsByTest, reloadAll]);

  // Fetch proctor events for the specific attempt open in Live Insights modal.
  // Refreshes every 10 s while the modal is open (live tests only).
  useEffect(() => {
    if (!liveInspectAttemptId) {
      return;
    }
    let alive = true;
    const pull = async () => {
      setLiveInsightLoading(true);
      const { data } = await supabase
        .from('proctor_events')
        .select('id, instant_attempt_id, rule_id, level, detail, duration_sec, at')
        .eq('instant_attempt_id', liveInspectAttemptId)
        .order('at', { ascending: false })
        .limit(200);
      if (alive) {
        setLiveInsightEvents((data as InstantProctorEventRow[]) ?? []);
        setLiveInsightLoading(false);
      }
    };
    void pull();
    const interval = window.setInterval(() => void pull(), 10_000);
    return () => {
      alive = false;
      window.clearInterval(interval);
    };
  }, [liveInspectAttemptId]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {viewMode === 'dashboard' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <Card
            title="Scheduled Tests (FA, Model & End-Sem · CO Attainment)"
            actions={<Chip tone="good">{scheduledBlueprints.length} scheduled</Chip>}
          >
            {scheduledBlueprints.length === 0 ? (
              <Empty
                title="No scheduled FA / Model / End-Sem exams yet"
                body='Go to "Session plan" and click "Auto-schedule FA, Model & End-Sem" to populate your course scheduled exams here.'
              />
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10 }}>
                {scheduledBlueprints.map((bp) => {
                  const existing = tests.find((t) => t.scheduled_exam_key === bp.key);
                  return (
                    <div
                      key={bp.key}
                      style={{
                        padding: 12,
                        borderRadius: 8,
                        border: '1px solid var(--border)',
                        background: 'var(--surface-alt)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                        justifyContent: 'space-between',
                      }}
                    >
                      <div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                          <strong>{bp.label}</strong>
                          <Chip tone={existing ? 'good' : 'warn'}>
                            {existing ? existing.status : 'Not created'}
                          </Chip>
                        </div>
                        <div className="mono" style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>
                          {bp.marks} marks · {bp.scheduledDate || 'Date TBD'}
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>
                          CO: {bp.coCode}
                          {existing ? ` · Code ${existing.test_code}` : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        className={existing ? 'btn field-sm' : 'btn btn-primary field-sm'}
                        onClick={() => openScheduledBlueprint(bp)}
                      >
                        {existing ? 'Open scheduled test' : 'Configure & create test'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>

          <Card
            title="Create new test & Additional exams (Non-Attainment)"
            actions={
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setScheduledExamCtx(null);
                  setViewMode('create');
                }}
              >
                + Create new test
              </button>
            }
          >
          <div role="tablist" aria-label="Filter instant tests by status" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
            {(
              [
                { key: 'all', label: `All (${tests.length})` },
                { key: 'active', label: `Live now (${tests.filter((t) => t.status === 'active').length})` },
                { key: 'scheduled', label: `Scheduled (${tests.filter((t) => t.status === 'scheduled').length})` },
                { key: 'finalized', label: `Completed (${tests.filter((t) => t.status === 'finalized').length})` },
              ] as const
            ).map((tab) => {
              const active = statusFilter === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setStatusFilter(tab.key)}
                  style={{
                    padding: '6px 14px',
                    borderRadius: 999,
                    border: active ? '1px solid var(--brand-light, #007AFF)' : '1px solid var(--border)',
                    background: active ? 'var(--brand-light, #007AFF)' : 'var(--surface-alt)',
                    color: active ? '#FFFFFF' : 'var(--ink)',
                    fontSize: 12.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                    transition: 'background-color 150ms ease, color 150ms ease, border-color 150ms ease',
                  }}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
          {tests.length === 0 ? (
            <Empty
              title="No instant coding tests yet"
              body='Click "+ Create new test" to set rubrics, proctoring level, target students, and questions.'
            />
          ) : (() => {
            const visibleTests = statusFilter === 'all' ? tests : tests.filter((t) => t.status === statusFilter);
            if (visibleTests.length === 0) {
              return (
                <Empty
                  title="No tests in this filter"
                  body="Switch filter tabs above or create a new instant coding test."
                />
              );
            }
            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {visibleTests.map((t) => {
                const tAtts = attemptsByTest[t.id] ?? [];
                return (
                  <div
                    key={t.id}
                    style={{
                      padding: 12,
                      border: '1px solid var(--border)',
                      borderRadius: 8,
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'stretch',
                      gap: 10,
                    }}
                  >
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap' }}>
                        <div style={{ flex: 1, minWidth: 200 }}>
                          <span className="mono" style={{ fontSize: 13, fontWeight: 700, padding: '2px 8px', background: '#DCEBE6', color: '#0E5E52', borderRadius: 4, marginRight: 8 }}>
                            {t.test_code}
                          </span>
                          <strong>{t.topic}</strong>
                        </div>
                        <div style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexShrink: 0, flexWrap: 'wrap' }}>
                          <Chip tone={t.status === 'active' ? 'good' : t.status === 'scheduled' ? 'warn' : 'neutral'}>
                            {t.status}
                          </Chip>
                          <Chip tone={t.is_scheduled_exam ? 'good' : 'neutral'}>
                            {t.is_scheduled_exam ? 'Scheduled · Attainment' : 'Additional · Non-attainment'}
                          </Chip>
                        </div>
                      </div>
                      <div style={{ fontSize: 12.5, color: 'var(--muted)', marginTop: 4 }}>
                        {t.question_count} Qs · {t.total_marks} marks · {tAtts.length} attempt(s)
                        {t.scheduled_at ? ` · ${formatDateTimeIst(t.scheduled_at)}` : ''}
                      </div>
                    </div>
                    <div style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn btn-primary field-sm"
                        onClick={() => {
                          setSelectedTestId(t.id);
                          setDetailTab('preview');
                          setViewMode('detail');
                        }}
                      >
                        Preview
                      </button>
                      {t.status === 'scheduled' && (
                        <button type="button" className="btn field-sm" onClick={() => openEditScheduledTest(t)}>
                          Edit
                        </button>
                      )}
                      {t.status === 'finalized' && (
                        <button
                          type="button"
                          className="btn field-sm"
                          disabled={busy}
                          onClick={() => openReopenModal(t)}
                        >
                          Reopen
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
              </div>
            );
          })()}
        </Card>
        </div>
      ) : null}

      {viewMode === 'detail' && selectedTest ? (() => {
        const dParts = [...(participantsByTest[selectedTest.id] ?? [])].sort((a, b) =>
          comparePrnLast4(
            studentMap.get(a.student_id)?.roll_no ?? '',
            studentMap.get(b.student_id)?.roll_no ?? '',
          ),
        );
        const dApprovedIds = new Set(
          dParts.filter((p) => (p.approval_status ?? 'approved') === 'approved').map((p) => p.student_id),
        );
        const dAtts = (attemptsByTest[selectedTest.id] ?? [])
          .filter((a) => dParts.length === 0 || dApprovedIds.has(a.student_id))
          .slice()
          .sort((a, b) => comparePrnLast4(a.prn, b.prn));
        const dPendingRequests = dParts.filter((p) => p.approval_status === 'pending');
        const attMap = new Map(dAtts.map((a) => [a.id, a]));
        return (
          <Card
            title={`${selectedTest.topic} (${selectedTest.test_code})`}
            actions={
              <button type="button" className="btn field-sm" onClick={() => setViewMode('dashboard')}>
                ← Back to dashboard
              </button>
            }
          >
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 14 }}>
              {selectedTest.status !== 'finalized' && (
                <button
                  type="button"
                  className="btn btn-primary field-sm"
                  disabled={busy}
                  onClick={() => {
                    setAttendanceTest(selectedTest);
                    setPresentIds(
                      dParts
                        .filter((p) => p.attendance_status === 'present' || p.attendance_status === 'pending')
                        .map((p) => p.student_id),
                    );
                  }}
                >
                  {selectedTest.status === 'scheduled' ? 'Confirm attendance & activate' : 'Attendance'}
                </button>
              )}
              {selectedTest.status !== 'finalized' && (
                <button
                  type="button"
                  className="btn field-sm"
                  disabled={busy}
                  onClick={() => {
                    setAddStudentTest(selectedTest);
                    setAddStudentIds([]);
                  }}
                >
                  Add students
                </button>
              )}
              {selectedTest.status !== 'scheduled' && selectedTest.status !== 'finalized' && (
                <button type="button" className="btn field-sm" disabled={busy} onClick={() => void toggleTestActive(selectedTest)}>
                  {selectedTest.active ? 'Close' : 'Reopen'}
                </button>
              )}
              {dAtts.length > 0 && selectedTest.status !== 'finalized' && (
                <button type="button" className="btn field-sm" disabled={busy} onClick={() => void finalizeMarks(selectedTest)}>
                  Submit & approve marks
                </button>
              )}
              <button type="button" className="btn field-sm" onClick={() => setReportCtx({ test: selectedTest, kind: 'marks' })}>
                Marks report
              </button>
              <button type="button" className="btn field-sm" onClick={() => setReportCtx({ test: selectedTest, kind: 'attendance' })}>
                Attendance report
              </button>
            </div>
            {dPendingRequests.length > 0 && (
              <div style={{ marginBottom: 14, padding: 10, borderRadius: 6, border: '1px solid var(--assist)', background: 'var(--assist-tint, #FFF8F0)' }}>
                <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 6 }}>
                  Join requests via code ({dPendingRequests.length} waiting approval — not in reports until approved)
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {dPendingRequests.map((req) => {
                    const prof = studentProfiles.find((s) => s.id === req.student_id);
                    const dispName = req.requested_name || prof?.full_name || prof?.email || req.student_id;
                    const dispPrn = req.requested_prn || prof?.roll_no || '—';
                    return (
                      <div key={req.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 13 }}>
                        <span>
                          <strong className="mono">{dispPrn}</strong> · {dispName}
                        </span>
                        <span style={{ display: 'inline-flex', gap: 6 }}>
                          <button
                            type="button"
                            className="btn btn-primary field-sm"
                            disabled={busy}
                            onClick={() => void reviewJoinRequest(selectedTest.id, req.student_id, true)}
                          >
                            Approve & admit
                          </button>
                          <button
                            type="button"
                            className="btn field-sm"
                            disabled={busy}
                            onClick={() => void reviewJoinRequest(selectedTest.id, req.student_id, false)}
                          >
                            Decline
                          </button>
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
            <div style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
              <button
                type="button"
                className={detailTab === 'monitor' ? 'btn btn-primary field-sm' : 'btn field-sm'}
                onClick={() => setDetailTab('monitor')}
              >
                Live monitor & event log ({dAtts.length})
              </button>
              <button
                type="button"
                className={detailTab === 'preview' ? 'btn btn-primary field-sm' : 'btn field-sm'}
                onClick={() => setDetailTab('preview')}
              >
                Preview questions & rubric
              </button>
              <button
                type="button"
                className={detailTab === 'marks' ? 'btn btn-primary field-sm' : 'btn field-sm'}
                onClick={() => setDetailTab('marks')}
              >
                Marks & inspection
              </button>
            </div>

            {detailTab === 'monitor' ? (() => {
              const liveCount = dAtts.filter((a) => !a.submitted_at && !a.auto_submitted_breach && !a.active_hold_rule && !a.cheating_marked).length;
              const subCount = dAtts.filter((a) => Boolean(a.submitted_at)).length;
              const lapsedCount = dAtts.filter((a) => Boolean(a.submitted_at && a.ended_reason === 'time_expired')).length;
              const flaggedCount = dAtts.filter((a) => Boolean(a.auto_submitted_breach || a.active_hold_rule || a.cheating_marked || (a.warning_count ?? 0) > 0)).length;
              const filteredAtts = dAtts.filter((a) => matchesAttemptFilter(a, attemptFilter, studentSearch, a.prn, a.student_name));
              return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
                    2nd proctor flag locks &amp; auto-submits the attempt · Click <strong>Allow to continue</strong> to unlock without resetting progress.
                  </div>
                  <div className="mono" style={{ fontSize: 11.5, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                    <span style={{ color: '#16a34a', fontWeight: 600 }}>Live: {liveCount}</span>
                    <span>Submitted: {subCount}</span>
                    <span style={{ color: '#d97706' }}>Time lapsed: {lapsedCount}</span>
                    <span style={{ color: flaggedCount > 0 ? '#dc2626' : 'var(--muted)', fontWeight: 600 }}>Flagged: {flaggedCount}</span>
                  </div>
                </div>
                <AttemptFilterBar
                  search={studentSearch}
                  onSearch={setStudentSearch}
                  filter={attemptFilter}
                  onFilter={setAttemptFilter}
                />
                {filteredAtts.length === 0 ? (
                  <Empty title="No matching attempts" body="Adjust your search or status filter, or wait for students to start." />
                ) : (
                  <div className="sticky-table-wrap">
                  <table className="compact-table">
                    <thead>
                      <tr>
                        <th>Student</th>
                        <th>Status &amp; proctoring</th>
                        <th>First / Last active</th>
                        <th>Time per question</th>
                        <th style={{ textAlign: 'right' }}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredAtts.map((a) => {
                        const isLockedByFlags = Boolean(a.auto_submitted_breach || a.active_hold_rule);
                        const statusInfo = formatAttemptStatus(a);
                        const lastActiveIso = a.last_heartbeat_at ?? a.submitted_at ?? a.started_at;
                        const qTimings = getAttemptQuestionTimings(a, selectedTest.question_count);
                        const studentFlags = proctorEvents.filter(
                          (ev) => ev.instant_attempt_id === a.id && ev.level !== 'S0',
                        );
                        const flagCount = Math.max(a.warning_count ?? 0, studentFlags.length);
                        return (
                          <tr key={a.id} style={{ verticalAlign: 'top' }}>
                            <td style={{ whiteSpace: 'nowrap' }}>
                              <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>{a.prn}</div>
                              <button
                                type="button"
                                onClick={() => setLiveInspectAttemptId(a.id)}
                                style={{
                                  background: 'none',
                                  border: 0,
                                  padding: 0,
                                  color: 'var(--accent)',
                                  fontWeight: 600,
                                  cursor: 'pointer',
                                  textDecoration: 'underline',
                                  textAlign: 'left',
                                  fontSize: 12.5,
                                }}
                              >
                                {a.student_name}
                              </button>
                            </td>
                            <td>
                              <Chip tone={statusInfo.tone}>
                                {statusInfo.label}
                              </Chip>
                              <div className="mono" style={{ fontSize: 11, marginTop: 4, color: flagCount > 0 ? 'var(--warn, #f59e0b)' : 'var(--muted)' }}>
                                Flags: {flagCount} · Integrity: {Math.round(a.integrity_score ?? 100)}/100
                              </div>
                              {studentFlags.length > 0 ? (
                                <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)', marginTop: 2 }}>
                                  {studentFlags.map((ev) => `${ev.rule_id} (${formatTimeOnlyIst(ev.at)})`).join(' · ')}
                                </div>
                              ) : null}
                            </td>
                            <td className="mono" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>
                              <div>1st: {formatShortIst(a.started_at)}</div>
                              <div style={{ color: 'var(--muted)' }}>Last: {formatShortIst(lastActiveIso)}</div>
                            </td>
                            <td className="mono" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>
                              {qTimings.length === 0 ? (
                                <span style={{ color: 'var(--muted)' }}>—</span>
                              ) : (
                                qTimings.map((qt) => (
                                  <div key={qt.idx} style={{ marginBottom: 2 }}>
                                    <strong>Q{qt.idx + 1}:</strong>{' '}
                                    {qt.durationSec !== null
                                      ? formatDurationSec(qt.durationSec)
                                      : qt.startedAt && !a.submitted_at
                                        ? 'In progress'
                                        : '—'}
                                    {qt.startedAt ? (
                                      <span style={{ color: 'var(--muted)' }}>
                                        {' '}({formatTimeOnlyIst(qt.startedAt)}
                                        {qt.endedAt ? ` → ${formatTimeOnlyIst(qt.endedAt)}` : ''})
                                      </span>
                                    ) : null}
                                  </div>
                                ))
                              )}
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 4, flexWrap: 'wrap' }}>
                                <button
                                  type="button"
                                  className="btn field-sm"
                                  style={{ padding: '3px 7px', fontSize: 11, height: 'auto', minHeight: 26, whiteSpace: 'nowrap' }}
                                  onClick={() => setLiveInspectAttemptId(a.id)}
                                >
                                  All flags
                                </button>
                                {(isLockedByFlags || Boolean(a.submitted_at) || (a.locked_idx?.length ?? 0) > 0) && !a.cheating_marked && selectedTest.status === 'active' ? (
                                  <button
                                    type="button"
                                    className="btn btn-primary field-sm"
                                    style={{ padding: '3px 7px', fontSize: 11, height: 'auto', minHeight: 26, whiteSpace: 'nowrap' }}
                                    disabled={busy}
                                    onClick={() => void allowContinueAttempt(a.id, a.prn)}
                                  >
                                    Allow to continue
                                  </button>
                                ) : null}
                                <button
                                  type="button"
                                  className="btn field-sm"
                                  title="Mark cheating & terminate"
                                  style={{ padding: '3px 7px', fontSize: 11, height: 'auto', minHeight: 26, whiteSpace: 'nowrap' }}
                                  disabled={busy || Boolean(a.cheating_marked)}
                                  onClick={() => void markCheatingAndTerminate(a.id, a.prn)}
                                >
                                  Mark cheating
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  </div>
                )}

                <div>
                  <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>
                    All flags &amp; proctor events with timestamps ({proctorEvents.length})
                  </div>
                  {proctorEvents.length === 0 ? (
                    <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>No proctor flags or events recorded yet.</div>
                  ) : (
                    <div style={{ overflowX: 'auto' }}>
                      <table>
                      <thead>
                        <tr>
                          <th>Timestamp (IST)</th>
                          <th>PRN</th>
                          <th>Student</th>
                          <th>Rule</th>
                          <th>Level</th>
                          <th>Detail</th>
                        </tr>
                      </thead>
                      <tbody>
                        {proctorEvents.map((ev) => {
                          const att = ev.instant_attempt_id ? attMap.get(ev.instant_attempt_id) : undefined;
                          return (
                            <tr key={ev.id}>
                              <td className="mono" style={{ whiteSpace: 'nowrap' }}>{formatDateTimeIst(ev.at)}</td>
                              <td className="mono">{att?.prn ?? '—'}</td>
                              <td>{att?.student_name ?? '—'}</td>
                              <td className="mono">{ev.rule_id}</td>
                              <td><Chip tone={ev.level === 'S2' || ev.level === 'S3' ? 'bad' : ev.level === 'S1' ? 'warn' : 'neutral'}>{ev.level}</Chip></td>
                              <td>{ev.detail}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
              );
            })() : null}

            {detailTab === 'preview' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <div>
                    <strong>Rubric:</strong> {selectedTest.question_count} Qs · {selectedTest.total_marks} total marks
                    (Pre-test {selectedTest.pretest_marks}, Viva {selectedTest.viva_marks}) · CO {selectedTest.co_code || '—'}
                  </div>
                  <button
                    type="button"
                    className="btn field-sm"
                    disabled={previewAssignLoading}
                    onClick={() => {
                      void (async () => {
                        setPreviewAssignLoading(true);
                        try {
                          const rows = await rpc<
                            Array<{ student_id: string; prn: string; full_name: string; assigned_titles: string[] }>
                          >('faculty_preview_instant_assignments', { p_test_id: selectedTest.id });
                          setPreviewAssignments(
                            (rows ?? []).slice().sort((a, b) => comparePrnLast4(a.prn, b.prn)),
                          );
                        } catch (err) {
                          onNotify(errorMessage(err), false);
                        } finally {
                          setPreviewAssignLoading(false);
                        }
                      })();
                    }}
                  >
                    {previewAssignLoading ? 'Loading assignments…' : 'Show per-student question assignments'}
                  </button>
                </div>
                {previewAssignments.length > 0 ? (
                  <div style={{ overflowX: 'auto', border: '1px solid var(--border)', borderRadius: 6, padding: 8 }}>
                    <div style={{ fontWeight: 600, marginBottom: 6 }}>
                      Per-student assigned questions ({previewAssignments.length})
                    </div>
                    <table className="compact-table">
                      <thead>
                        <tr>
                          <th>PRN</th>
                          <th>Student</th>
                          <th>Assigned question(s)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {previewAssignments.map((row) => (
                          <tr key={row.student_id}>
                            <td className="mono">{row.prn}</td>
                            <td>{row.full_name}</td>
                            <td>{(row.assigned_titles ?? []).join(' · ') || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
                {(selectedTest.questions ?? []).map((q, idx) => (
                  <div key={q.id ?? idx} style={{ padding: 10, border: '1px solid var(--border)', borderRadius: 6 }}>
                    <div style={{ fontWeight: 600 }}>#{idx + 1} · {q.title} ({q.difficulty}, {q.marks} marks)</div>
                    <div style={{ marginTop: 4, whiteSpace: 'pre-wrap', color: 'var(--muted)' }}>{q.statement}</div>
                  </div>
                ))}
              </div>
            ) : null}

            {detailTab === 'marks' ? (() => {
              const filteredMarksAtts = dAtts.filter((a) =>
                matchesAttemptFilter(a, attemptFilter, studentSearch, a.prn, a.student_name),
              );
              return dAtts.length === 0 ? (
                <Empty title="No student attempts yet" body="Attempts will appear here once students start the assessment." />
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <AttemptFilterBar
                    search={studentSearch}
                    onSearch={setStudentSearch}
                    filter={attemptFilter}
                    onFilter={setAttemptFilter}
                  />
                  {filteredMarksAtts.length === 0 ? (
                    <Empty title="No matching students" body="Try clearing your search or status filter." />
                  ) : (
                    <div className="sticky-table-wrap">
                      <table className="compact-table">
                        <thead>
                          <tr>
                            <th>PRN &amp; Student</th>
                            <th>Code written &amp; test cases</th>
                            <th>Marks breakdown</th>
                            <th>Status</th>
                            <th style={{ textAlign: 'right', minWidth: 220 }}>Override &amp; Approve</th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredMarksAtts.map((a) => {
                        const ansList = Object.entries(a.answers ?? {});
                        const ovVal = inlineOverrides[a.id] ?? (a.coding_override_score !== null ? String(a.coding_override_score) : '');
                        const reasonVal = inlineReasons[a.id] ?? (a.override_reason ?? '');
                        return (
                          <tr key={a.id} style={{ verticalAlign: 'top' }}>
                            <td style={{ whiteSpace: 'nowrap' }}>
                              <div className="mono" style={{ fontSize: 11.5, fontWeight: 600 }}>{a.prn}</div>
                              <div style={{ fontSize: 12.5 }}>{a.student_name}</div>
                            </td>
                            <td style={{ minWidth: 320, maxWidth: 460 }}>
                              {ansList.length === 0 ? (
                                <span style={{ fontSize: 12, color: 'var(--muted)' }}>No code saved yet.</span>
                              ) : (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                  {ansList.map(([qid, ans]) => (
                                    <div key={qid} style={{ border: '1px solid var(--border)', borderRadius: 6, padding: 6 }}>
                                      <div className="mono" style={{ fontSize: 11, fontWeight: 600, marginBottom: 4, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                                        <span>{qid}</span>
                                        <span>· {ans.lang ?? '—'}</span>
                                        <span>· Vis {ans.visible_passed ?? 0}/{ans.visible_total ?? 0}</span>
                                        <span>· Hid {ans.hidden_passed ?? 0}/{ans.hidden_total ?? 0}</span>
                                        <span>· {ans.marks_awarded ?? 0}m</span>
                                      </div>
                                      <pre
                                        className="mono"
                                        style={{
                                          margin: 0,
                                          maxHeight: 110,
                                          overflow: 'auto',
                                          fontSize: 11,
                                          lineHeight: 1.4,
                                          padding: 6,
                                          borderRadius: 4,
                                          background: '#161614',
                                          color: '#E8E6DF',
                                          whiteSpace: 'pre-wrap',
                                          wordBreak: 'break-word',
                                        }}
                                      >
                                        {ans.code?.trim() ? ans.code : '// No code'}
                                      </pre>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </td>
                            <td className="mono" style={{ fontSize: 11.5, whiteSpace: 'nowrap' }}>
                              <div>Pre: {a.pretest_score}/{selectedTest.pretest_marks}</div>
                              <div>Code: {a.coding_score}</div>
                              <div>Override: {a.coding_override_score ?? '—'}</div>
                              <div>Viva: {a.viva_score}/{selectedTest.viva_marks}</div>
                              <div style={{ fontWeight: 700, marginTop: 2 }}>
                                Total: {a.final_score}/{selectedTest.total_marks}
                              </div>
                            </td>
                            <td>
                              <Chip tone={a.marks_approved ? 'good' : a.code_approved ? 'neutral' : 'warn'}>
                                {a.marks_approved ? 'Approved' : a.code_approved ? 'Code ok' : 'Pending'}
                              </Chip>
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 5, alignItems: 'flex-end' }}>
                                <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                                  <input
                                    type="number"
                                    step="0.5"
                                    min={0}
                                    max={a.coding_score}
                                    aria-label={`Override marks for ${a.prn}`}
                                    className="field field-sm mono"
                                    style={{ width: 82 }}
                                    placeholder={`0-${a.coding_score}`}
                                    value={ovVal}
                                    onChange={(e) => setInlineOverrides((prev) => ({ ...prev, [a.id]: e.target.value }))}
                                  />
                                  <button
                                    type="button"
                                    className="btn field-sm"
                                    style={{ padding: '4px 8px', fontSize: 11 }}
                                    disabled={busy}
                                    onClick={() => void saveInlineStudentGrade(a, Boolean(a.code_approved))}
                                  >
                                    Save
                                  </button>
                                </div>
                                {ovVal.trim() !== '' ? (
                                  <input
                                    type="text"
                                    className="field field-sm"
                                    style={{ width: 170, fontSize: 11 }}
                                    placeholder="Override reason"
                                    value={reasonVal}
                                    onChange={(e) => setInlineReasons((prev) => ({ ...prev, [a.id]: e.target.value }))}
                                  />
                                ) : null}
                                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                                  <button
                                    type="button"
                                    className={a.code_approved || a.marks_approved ? 'btn field-sm' : 'btn btn-primary field-sm'}
                                    style={{ padding: '4px 8px', fontSize: 11 }}
                                    disabled={busy}
                                    onClick={() => void saveInlineStudentGrade(a, true)}
                                  >
                                    {a.code_approved || a.marks_approved ? 'Re-approve' : 'Approve'}
                                  </button>
                                  <button
                                    type="button"
                                    className="btn field-sm"
                                    style={{ padding: '4px 8px', fontSize: 11 }}
                                    onClick={() => {
                                      setInspectCtx({ test: selectedTest, attempt: a });
                                      setGradeApprove(a.code_approved || true);
                                      setGradeOverride(a.coding_override_score !== null ? String(a.coding_override_score) : '');
                                      setGradeReason(a.override_reason ?? '');
                                      setGradeViva(String(a.viva_score ?? 0));
                                    }}
                                  >
                                    Full inspect
                                  </button>
                                </div>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                  )}
                </div>
              );
            })() : null}
          </Card>
        );
      })() : null}

      {viewMode === 'create' ? (
      <Card
        title={scheduledExamCtx ? `Configure scheduled test · ${scheduledExamCtx.label} (${scheduledExamCtx.marks} marks)` : 'Schedule or create instant coding test'}
        actions={
          <button type="button" className="btn field-sm" onClick={() => setViewMode('dashboard')}>
            ← Back to dashboard
          </button>
        }
      >
        <form onSubmit={publishTest} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(165px, 1fr))', gap: 10 }}>
            <label className="field-label" style={{ gridColumn: 'span 2' }}>
              Topic
              <input
                className="field"
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                placeholder="e.g. Arrays & Two Pointers"
              />
            </label>
            <label className="field-label">
              No. of coding Qs
              <input
                className="field mono"
                type="number"
                min={1}
                max={20}
                value={questionCount}
                onChange={(e) => {
                  const next = Math.max(1, Number(e.target.value));
                  setQuestionCount(next);
                  setMarkMatrixApproved(false);
                }}
              />
            </label>
            {questionCount === 1 ? (
              <>
                <label className="field-label">
                  Coding difficulty
                  <select
                    className="field"
                    value={difficulty}
                    onChange={(e) => {
                      const val = e.target.value as 'easy' | 'medium' | 'hard' | 'mixed';
                      setDifficulty(val);
                      setSlotDifficulties((prev) => {
                        const next = [...prev];
                        next[0] = val;
                        return next;
                      });
                      setMarkMatrixApproved(false);
                    }}
                  >
                    <option value="easy">Easy</option>
                    <option value="medium">Medium</option>
                    <option value="hard">Hard</option>
                    <option value="mixed">Mixed</option>
                  </select>
                </label>
                <label className="field-label">
                  Mapped CO
                  <select className="field" value={selectedCo?.id ?? ''} onChange={(e) => setCoId(e.target.value)}>
                    {outcomes.length === 0 ? <option value="">None</option> : null}
                    {outcomes.map((co) => (
                      <option key={co.id} value={co.id}>
                        {co.code} (L{co.btl})
                      </option>
                    ))}
                  </select>
                </label>
              </>
            ) : null}
          </div>

          {questionCount > 1 ? (
            <div style={{ padding: 10, borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-subtle)' }}>
              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>
                Individual question difficulty & CO mapping ({questionCount} questions)
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
                {Array.from({ length: questionCount }, (_, idx) => (
                  <div key={idx} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, padding: 8, borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)' }}>
                    <label className="field-label">
                      Q{idx + 1} difficulty
                      <select
                        className="field field-sm"
                        value={slotDifficulties[idx] ?? difficulty}
                        onChange={(e) => {
                          const val = e.target.value as 'easy' | 'medium' | 'hard' | 'mixed';
                          setSlotDifficulties((prev) => {
                            const next = Array.from({ length: questionCount }, (_, i) => prev[i] ?? difficulty);
                            next[idx] = val;
                            return next;
                          });
                          setMarkMatrixApproved(false);
                        }}
                      >
                        <option value="easy">Easy</option>
                        <option value="medium">Medium</option>
                        <option value="hard">Hard</option>
                        <option value="mixed">Mixed</option>
                      </select>
                    </label>
                    <label className="field-label">
                      Q{idx + 1} CO
                      <select
                        className="field field-sm"
                        value={getSlotCo(idx + 1)?.id ?? ''}
                        onChange={(e) => {
                          const val = e.target.value;
                          setSlotCoIds((prev) => {
                            const next = Array.from({ length: questionCount }, (_, i) => prev[i] ?? (selectedCo?.id ?? ''));
                            next[idx] = val;
                            return next;
                          });
                          setMarkMatrixApproved(false);
                        }}
                      >
                        {outcomes.length === 0 ? <option value="">None</option> : null}
                        {outcomes.map((co) => (
                          <option key={co.id} value={co.id}>
                            {co.code} (L{co.btl})
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <div style={{ padding: 10, borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-subtle)' }}>
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>
              Rubric & weightage (Total: {computedTotalMarks} marks · Pre-test, Post-lab & Viva can be 0; ≥1 visible & ≥1 hidden test mandatory)
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))', gap: 10 }}>
              <label className="field-label">
                Visible tests (min 1)
                <input
                  className="field mono"
                  type="number"
                  min={1}
                  max={10}
                  value={visibleCount}
                  onChange={(e) => {
                    setVisibleCount(Math.max(1, Number(e.target.value)));
                    setMarkMatrixApproved(false);
                  }}
                />
              </label>
              <label className="field-label">
                Visible marks / Q
                <input
                  className="field mono"
                  type="number"
                  min={0}
                  step="0.5"
                  value={visibleMarks}
                  onChange={(e) => {
                    setVisibleMarks(Math.max(0, Number(e.target.value)));
                    setMarkMatrixApproved(false);
                  }}
                />
              </label>
              <label className="field-label">
                Hidden tests (min 1)
                <input
                  className="field mono"
                  type="number"
                  min={1}
                  max={10}
                  value={hiddenCount}
                  onChange={(e) => {
                    setHiddenCount(Math.max(1, Number(e.target.value)));
                    setMarkMatrixApproved(false);
                  }}
                />
              </label>
              <label className="field-label">
                Hidden marks / Q
                <input
                  className="field mono"
                  type="number"
                  min={0}
                  step="0.5"
                  value={hiddenMarks}
                  onChange={(e) => {
                    setHiddenMarks(Math.max(0, Number(e.target.value)));
                    setMarkMatrixApproved(false);
                  }}
                />
              </label>
              <label className="field-label">
                Pre-test MCQs (0 = none)
                <input
                  className="field mono"
                  type="number"
                  min={0}
                  max={20}
                  value={pretestCount}
                  onChange={(e) => {
                    syncPretestSlots(Math.min(20, Math.max(0, Math.trunc(Number(e.target.value) || 0))));
                    setMarkMatrixApproved(false);
                  }}
                />
              </label>
              <label className="field-label">
                Pre-test difficulty
                <select
                  className="field"
                  disabled={pretestCount === 0}
                  value={pretestDifficulty}
                  onChange={(e) => {
                    setPretestDifficulty(e.target.value as 'easy' | 'medium' | 'hard' | 'mixed');
                    setMarkMatrixApproved(false);
                  }}
                >
                  <option value="easy">Easy</option>
                  <option value="medium">Medium</option>
                  <option value="hard">Hard</option>
                  <option value="mixed">Mixed</option>
                </select>
              </label>
              <label className="field-label">
                Pre-test marks (0 = none)
                <input
                  className="field mono"
                  type="number"
                  min={0}
                  step="0.5"
                  disabled={pretestCount === 0}
                  value={pretestCount === 0 ? 0 : pretestMarks}
                  onChange={(e) => {
                    setPretestMarks(Math.max(0, Number(e.target.value)));
                    setMarkMatrixApproved(false);
                  }}
                />
              </label>
              <label className="field-label">
                Post-lab test MCQs (0 = none)
                <input
                  className="field mono"
                  type="number"
                  min={0}
                  max={20}
                  value={posttestCount}
                  onChange={(e) => {
                    setPosttestCount(Math.min(20, Math.max(0, Math.trunc(Number(e.target.value) || 0))));
                    setMarkMatrixApproved(false);
                  }}
                />
              </label>
              <label className="field-label">
                Post-lab difficulty
                <select
                  className="field"
                  disabled={posttestCount === 0}
                  value={posttestDifficulty}
                  onChange={(e) => {
                    setPosttestDifficulty(e.target.value as 'easy' | 'medium' | 'hard' | 'mixed');
                    setMarkMatrixApproved(false);
                  }}
                >
                  <option value="easy">Easy</option>
                  <option value="medium">Medium</option>
                  <option value="hard">Hard</option>
                  <option value="mixed">Mixed</option>
                </select>
              </label>
              <label className="field-label">
                Post-lab marks (0 = none)
                <input
                  className="field mono"
                  type="number"
                  min={0}
                  step="0.5"
                  disabled={posttestCount === 0}
                  value={posttestCount === 0 ? 0 : posttestMarks}
                  onChange={(e) => {
                    setPosttestMarks(Math.max(0, Number(e.target.value)));
                    setMarkMatrixApproved(false);
                  }}
                />
              </label>
              <label className="field-label">
                Viva marks (0 = none)
                <input
                  className="field mono"
                  type="number"
                  min={0}
                  step="0.5"
                  value={vivaMarks}
                  onChange={(e) => {
                    setVivaMarks(Math.max(0, Number(e.target.value)));
                    setMarkMatrixApproved(false);
                  }}
                />
              </label>
            </div>

            <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
                <div style={{ fontSize: 12, fontWeight: 600 }}>Mark allocation matrix (approve before fixing proctoring level)</div>
                {markMatrixApproved ? (
                  <span className="chip chip-ok">Mark matrix approved</span>
                ) : (
                  <button
                    type="button"
                    className="btn btn-primary field-sm"
                    onClick={() => setMarkMatrixApproved(true)}
                  >
                    Approve mark allocation matrix
                  </button>
                )}
              </div>
              <div style={{ overflowX: 'auto' }}>
                <table className="table" style={{ fontSize: 12 }}>
                  <thead>
                    <tr>
                      <th>Component</th>
                      <th>Details</th>
                      <th className="mono">Marks</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>Pre-test</td>
                      <td>{pretestCount > 0 ? `${pretestCount} MCQs (${pretestDifficulty})` : 'None'}</td>
                      <td className="mono">{pretestCount > 0 ? pretestMarks : 0}</td>
                    </tr>
                    {Array.from({ length: questionCount }, (_, idx) => (
                      <tr key={idx}>
                        <td>Coding Q{idx + 1}</td>
                        <td>
                          {getSlotCo(idx + 1)?.code ?? 'CO1'} · {slotDifficulties[idx] ?? difficulty} · {visibleCount} visible ({visibleMarks}m) + {hiddenCount} hidden ({hiddenMarks}m)
                        </td>
                        <td className="mono">{visibleMarks + hiddenMarks}</td>
                      </tr>
                    ))}
                    <tr>
                      <td>Post-lab test</td>
                      <td>{posttestCount > 0 ? `${posttestCount} MCQs (${posttestDifficulty})` : 'None'}</td>
                      <td className="mono">{posttestCount > 0 ? posttestMarks : 0}</td>
                    </tr>
                    <tr>
                      <td>Viva</td>
                      <td>{vivaMarks > 0 ? 'Faculty oral evaluation' : 'None'}</td>
                      <td className="mono">{vivaMarks}</td>
                    </tr>
                    <tr style={{ fontWeight: 700, background: 'var(--surface)' }}>
                      <td>Grand total</td>
                      <td>{questionCount} coding Qs + assessments</td>
                      <td className="mono">{computedTotalMarks}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {pretestCount > 0 && (
            <div style={{ padding: 10, borderRadius: 6, border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontSize: 12, fontWeight: 600 }}>Pre-test MCQ questions ({pretestQuestions.length})</div>
              {pretestQuestions.map((pq, i) => (
                <div key={pq.id} style={{ padding: 8, borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)' }}>
                  <input
                    className="field field-sm"
                    placeholder={`MCQ ${i + 1} question stem`}
                    value={pq.stem}
                    onChange={(e) =>
                      setPretestQuestions((prev) => prev.map((x, xi) => (xi === i ? { ...x, stem: e.target.value } : x)))
                    }
                    style={{ marginBottom: 6 }}
                  />
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 6 }}>
                    {pq.options.map((opt, oi) => (
                      <div key={oi} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                        <input
                          type="radio"
                          name={`ans-${pq.id}`}
                          checked={pq.correct_index === oi}
                          onChange={() =>
                            setPretestQuestions((prev) =>
                              prev.map((x, xi) => (xi === i ? { ...x, correct_index: oi } : x)),
                            )
                          }
                        />
                        <input
                          className="field field-sm"
                          placeholder={`Option ${oi + 1}`}
                          value={opt}
                          onChange={(e) =>
                            setPretestQuestions((prev) =>
                              prev.map((x, xi) =>
                                xi === i
                                  ? {
                                      ...x,
                                      options: x.options.map((o, ooi) => (ooi === oi ? e.target.value : o)) as [
                                        string,
                                        string,
                                        string,
                                        string,
                                      ],
                                    }
                                  : x,
                              ),
                            )
                          }
                        />
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div style={{ padding: 10, borderRadius: 6, border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <div style={{ fontSize: 12, fontWeight: 600 }}>
                Time duration (Total: {computedTotalDuration} min)
              </div>
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 12.5 }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <input
                    type="radio"
                    name="duration-mode"
                    checked={sameDurationPerQ}
                    onChange={() => setSameDurationPerQ(true)}
                  />
                  Same time duration for all Qs
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <input
                    type="radio"
                    name="duration-mode"
                    checked={!sameDurationPerQ}
                    onChange={() => setSameDurationPerQ(false)}
                  />
                  Question-wise time duration
                </label>
              </div>
            </div>
            {sameDurationPerQ ? (
              <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                <label className="field-label">
                  Total time duration (minutes)
                  <input
                    className="field field-sm mono"
                    type="number"
                    min={1}
                    max={300}
                    value={totalDurationMinutes}
                    onChange={(e) => setTotalDurationMinutes(Math.max(1, Number(e.target.value) || 1))}
                    style={{ width: 130 }}
                  />
                </label>
                <span className="mono" style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 14 }}>
                  ~{Math.max(1, Math.round(totalDurationMinutes / Math.max(1, questionCount)))} min per question (auto-submits on expiry)
                </span>
              </div>
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))', gap: 8 }}>
                {Array.from({ length: questionCount }, (_, idx) => (
                  <label key={idx} className="field-label">
                    Q{idx + 1} duration (min)
                    <input
                      className="field field-sm mono"
                      type="number"
                      min={1}
                      max={180}
                      value={slotDurations[idx] ?? 30}
                      onChange={(e) => {
                        const val = Math.max(1, Number(e.target.value) || 1);
                        setSlotDurations((prev) => {
                          const next = Array.from({ length: questionCount }, (_, i) => prev[i] ?? 30);
                          next[idx] = val;
                          return next;
                        });
                      }}
                    />
                  </label>
                ))}
              </div>
            )}
          </div>

          <div style={{ padding: 10, borderRadius: 6, border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 12, fontWeight: 600 }}>Target students & schedule</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
              <label className="field-label">
                Assign to
                <select
                  className="field field-sm"
                  value={scopeType}
                  onChange={(e) => setScopeType(e.target.value as 'class' | 'batch' | 'students')}
                >
                  <option value="class">1. Whole class ({enrollments.length} students)</option>
                  <option value="batch">2. Particular batch(es)</option>
                  <option value="students">3. Particular students</option>
                </select>
              </label>
              <label className="field-label">
                Schedule date & time (optional)
                <input
                  type="datetime-local"
                  className="field field-sm"
                  value={scheduledAt}
                  onChange={(e) => setScheduledAt(e.target.value)}
                />
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, marginTop: 14 }}>
                <input
                  type="checkbox"
                  checked={activateNow}
                  onChange={(e) => setActivateNow(e.target.checked)}
                />
                Activate immediately (unchecked = schedule for exam-day attendance confirmation)
              </label>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', paddingTop: 6, borderTop: '1px solid var(--border)' }}>
              <label className="field-label">
                Proctoring level
                <select
                  className="field field-sm"
                  disabled={!markMatrixApproved}
                  value={proctorLevel}
                  onChange={(e) => {
                    const lvl = Number(e.target.value) as 1 | 2 | 3;
                    setProctorLevel(lvl);
                    if (lvl === 3) {
                      setProctorCamera(true);
                      setProctorMic(true);
                    } else if (lvl === 1) {
                      setProctorCamera(false);
                      setProctorMic(false);
                    }
                  }}
                >
                  <option value={2}>Level 2 · Moderate (Default)</option>
                  <option value={1}>Level 1 · Minimum (Lockdown only)</option>
                  <option value={3}>Level 3 · High (Cam + Mic + Screen)</option>
                </select>
              </label>
              {proctorLevel === 2 ? (
                <>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, marginTop: 14 }}>
                    <input type="checkbox" disabled={!markMatrixApproved} checked={proctorCamera} onChange={(e) => setProctorCamera(e.target.checked)} />
                    Camera + AI rules
                  </label>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, marginTop: 14 }}>
                    <input type="checkbox" disabled={!markMatrixApproved} checked={proctorMic} onChange={(e) => setProctorMic(e.target.checked)} />
                    Microphone + audio rules
                  </label>
                </>
              ) : null}
              <span className="mono" style={{ fontSize: 11.5, color: !markMatrixApproved ? 'var(--danger)' : 'var(--muted)', marginTop: 14 }}>
                {!markMatrixApproved
                  ? 'Approve mark allocation matrix above before setting proctoring level'
                  : proctorLevel === 3
                    ? 'Camera, mic & entire-screen share required'
                    : proctorLevel === 2
                      ? 'Entire-screen share & lockdown required; camera/mic optional'
                      : 'Browser lockdown & code checks only'}
              </span>
            </div>

            {scopeType === 'batch' && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                {batches.map((b) => (
                  <label key={b.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5 }}>
                    <input
                      type="checkbox"
                      checked={targetBatchIds.includes(b.id)}
                      onChange={() =>
                        setTargetBatchIds((prev) =>
                          prev.includes(b.id) ? prev.filter((id) => id !== b.id) : [...prev, b.id],
                        )
                      }
                    />
                    {b.name}
                  </label>
                ))}
              </div>
            )}

            {scopeType === 'students' && (
              <div style={{ maxHeight: 150, overflowY: 'auto', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 6 }}>
                {[...enrollments]
                  .sort((a, b) =>
                    comparePrnLast4(
                      studentMap.get(a.student_id)?.roll_no ?? '',
                      studentMap.get(b.student_id)?.roll_no ?? '',
                    ),
                  )
                  .map((e) => {
                  const sp = studentMap.get(e.student_id);
                  return (
                    <label key={e.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                      <input
                        type="checkbox"
                        checked={targetStudentIds.includes(e.student_id)}
                        onChange={() =>
                          setTargetStudentIds((prev) =>
                            prev.includes(e.student_id)
                              ? prev.filter((id) => id !== e.student_id)
                              : [...prev, e.student_id],
                          )
                        }
                      />
                      <span className="mono">{sp?.roll_no ?? '—'}</span>
                      <span>{sp?.full_name ?? e.student_id.slice(0, 6)}</span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
            <span className="field-label" style={{ margin: 0 }}>Allowed languages:</span>
            {ALL_LANGS.map((l) => (
              <label key={l.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
                <input type="checkbox" checked={langs.includes(l.id)} onChange={() => toggleLang(l.id)} />
                {l.label}
              </label>
            ))}
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <button type="button" className="btn" disabled={busy} onClick={() => void generateAiBuckets(false)}>
              {genProgress || `Generate ${bucketTarget} AI questions (${questionCount} buckets × ${perBucketTarget} each)`}
            </button>
            {questions.length > 0 && questions.length < bucketTarget ? (
              <button type="button" className="btn" disabled={busy} onClick={() => void generateAiBuckets(true)}>
                Regenerate balance ({bucketTarget - questions.length})
              </button>
            ) : null}
            <button type="button" className="btn" disabled={busy} onClick={addManualQuestion}>
              + Add manual question
            </button>
            <label className="btn" style={{ cursor: 'pointer', margin: 0 }}>
              Upload Excel
              <input
                type="file"
                accept=".xlsx,.csv"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleUploadQuestions(file);
                  e.target.value = '';
                }}
              />
            </label>
            <button type="button" className="btn" onClick={() => downloadExcelTemplate()}>
              Excel template
            </button>
            <span className={approvedQuestions.length >= approveTarget && allSlotsHaveApproved ? 'chip chip-ok' : 'chip'}>
              Approved: {approvedQuestions.length}/{approveTarget}
            </span>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={busy || !markMatrixApproved || approvedQuestions.length < approveTarget || !allSlotsHaveApproved}
            >
              {busy && !genProgress ? 'Saving…' : activateNow ? 'Publish & activate now' : 'Schedule test & notify students'}
            </button>
          </div>

          {(() => {
            const slotQs = questions.filter((x) => x.slot === activeSlot);
            const activeQ = slotQs.find((x) => x.variant === activeVariant) ?? slotQs[0] ?? null;
            const updateQ = (patch: Partial<InstantQuestionDraft>) => {
              if (!activeQ) return;
              setQuestions((prev) => prev.map((x) => (x.id === activeQ.id ? { ...x, ...patch } : x)));
            };
            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                  {Array.from({ length: questionCount }, (_, idx) => idx + 1).map((s) => {
                    const slotCount = questions.filter((x) => x.slot === s).length;
                    const slotApproved = questions.filter((x) => x.slot === s && x.approved).length;
                    return (
                      <button
                        key={s}
                        type="button"
                        className={activeSlot === s ? 'btn btn-primary field-sm' : 'btn field-sm'}
                        onClick={() => {
                          setActiveSlot(s);
                          setActiveVariant(1);
                        }}
                      >
                        Q{s} Bucket ({slotApproved}/{slotCount})
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    className="btn field-sm"
                    onClick={() => downloadExcelTemplate(activeSlot)}
                  >
                    Download Q{activeSlot} sample
                  </button>
                  <label className="btn field-sm" style={{ cursor: 'pointer', margin: 0 }}>
                    Upload Q{activeSlot} Excel
                    <input
                      type="file"
                      accept=".xlsx,.csv"
                      style={{ display: 'none' }}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) void handleUploadQuestions(file, activeSlot);
                        e.target.value = '';
                      }}
                    />
                  </label>
                  {activeQ ? (
                    <>
                      <span style={{ fontSize: 12, color: 'var(--muted)', marginLeft: 8 }}>Variant:</span>
                      <select
                        className="field field-sm"
                        value={activeQ.variant}
                        onChange={(e) => setActiveVariant(Number(e.target.value))}
                        style={{ width: 110 }}
                      >
                        {slotQs.map((v) => (
                          <option key={v.id} value={v.variant}>
                            #{v.variant} {v.approved ? '✓' : v.validated ? '•' : ''}
                          </option>
                        ))}
                      </select>
                      <span className={activeQ.approved ? 'chip chip-ok' : activeQ.validated ? 'chip' : 'chip chip-warn'}>
                        {activeQ.approved ? 'Approved' : activeQ.validated ? 'Validated' : 'Needs validation'}
                      </span>
                    </>
                  ) : null}
                </div>
                {!activeQ ? (
                  <div className="muted" style={{ fontSize: 12.5, padding: 10, border: '1px dashed var(--border)', borderRadius: 6 }}>
                    No questions in Q{activeSlot} Bucket yet. Click Regenerate balance or + Add manual question.
                  </div>
                ) : (
                <div style={{ padding: 10, border: '1px solid var(--border)', borderRadius: 6, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <input
                      className="field field-sm"
                      value={activeQ.title}
                      onChange={(e) => updateQ({ title: e.target.value, validated: false, approved: false })}
                      style={{ fontWeight: 600, flex: '1 1 240px' }}
                    />
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="btn field-sm"
                        disabled={validatingId === activeQ.id}
                        onClick={() => void validateQuestionDraft(activeQ.id)}
                      >
                        {validatingId === activeQ.id ? 'Validating…' : 'Validate'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary field-sm"
                        disabled={!activeQ.validated || Boolean(activeQ.approved)}
                        onClick={() => approveQuestionDraft(activeQ.id)}
                      >
                        {activeQ.approved ? 'Approved' : 'Approve'}
                      </button>
                      <button type="button" className="btn field-sm" onClick={() => discardQuestionDraft(activeQ.id)}>
                        Discard
                      </button>
                    </div>
                  </div>
                  {activeQ.validation_note ? (
                    <div
                      className="mono"
                      style={{
                        fontSize: 11.5,
                        padding: '6px 8px',
                        borderRadius: 4,
                        background: activeQ.validated ? 'rgba(16, 185, 129, 0.1)' : 'rgba(239, 68, 68, 0.1)',
                        color: activeQ.validated ? 'var(--ok)' : 'var(--danger)',
                      }}
                    >
                      {activeQ.validation_note}
                    </div>
                  ) : null}
                  <textarea
                    className="field"
                    rows={3}
                    value={activeQ.statement}
                    onChange={(e) => updateQ({ statement: e.target.value, validated: false, approved: false })}
                    style={{ height: 'auto', padding: 8 }}
                  />
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 10 }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div style={{ fontSize: 12, fontWeight: 600 }}>Visible test cases ({activeQ.visible_tests.length})</div>
                      {activeQ.visible_tests.map((tc, ti) => (
                        <div key={ti} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                          <textarea
                            className="field mono"
                            rows={2}
                            placeholder={`Visible #${ti + 1} stdin`}
                            value={tc.input}
                            onChange={(e) => {
                              const next = activeQ.visible_tests.map((x, xi) => (xi === ti ? { ...x, input: e.target.value } : x));
                              updateQ({ visible_tests: next, validated: false, approved: false });
                            }}
                            style={{ height: 'auto', padding: 6, fontSize: 11.5 }}
                          />
                          <textarea
                            className="field mono"
                            rows={2}
                            placeholder={`Visible #${ti + 1} expected`}
                            value={tc.expected}
                            onChange={(e) => {
                              const next = activeQ.visible_tests.map((x, xi) => (xi === ti ? { ...x, expected: e.target.value } : x));
                              updateQ({ visible_tests: next, validated: false, approved: false });
                            }}
                            style={{ height: 'auto', padding: 6, fontSize: 11.5 }}
                          />
                        </div>
                      ))}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div style={{ fontSize: 12, fontWeight: 600 }}>Hidden test cases ({activeQ.hidden_tests.length})</div>
                      {activeQ.hidden_tests.map((tc, ti) => (
                        <div key={ti} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                          <textarea
                            className="field mono"
                            rows={2}
                            placeholder={`Hidden #${ti + 1} stdin`}
                            value={tc.input}
                            onChange={(e) => {
                              const next = activeQ.hidden_tests.map((x, xi) => (xi === ti ? { ...x, input: e.target.value } : x));
                              updateQ({ hidden_tests: next, validated: false, approved: false });
                            }}
                            style={{ height: 'auto', padding: 6, fontSize: 11.5 }}
                          />
                          <textarea
                            className="field mono"
                            rows={2}
                            placeholder={`Hidden #${ti + 1} expected`}
                            value={tc.expected}
                            onChange={(e) => {
                              const next = activeQ.hidden_tests.map((x, xi) => (xi === ti ? { ...x, expected: e.target.value } : x));
                              updateQ({ hidden_tests: next, validated: false, approved: false });
                            }}
                            style={{ height: 'auto', padding: 6, fontSize: 11.5 }}
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 12, fontWeight: 600 }}>Reference solution code</span>
                      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                        {langs.map((l) => {
                          const selectedRefLang = langs.includes(activeRefLang) ? activeRefLang : (langs[0] ?? 'c');
                          return (
                            <button
                              key={l}
                              type="button"
                              className={selectedRefLang === l ? 'btn btn-primary field-sm' : 'btn field-sm'}
                              onClick={() => setActiveRefLang(l)}
                            >
                              {l.toUpperCase()}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    {(() => {
                      const selectedRefLang = langs.includes(activeRefLang) ? activeRefLang : (langs[0] ?? 'c');
                      return (
                        <textarea
                          className="field mono"
                          rows={6}
                          placeholder={`Enter ${selectedRefLang.toUpperCase()} reference solution (reads stdin, prints stdout)`}
                          value={activeQ.references?.[selectedRefLang] ?? ''}
                          onChange={(e) =>
                            updateQ({
                              references: { ...(activeQ.references ?? {}), [selectedRefLang]: e.target.value },
                              validated: false,
                              approved: false,
                            })
                          }
                          style={{ height: 'auto', padding: 8, fontSize: 12 }}
                        />
                      );
                    })()}
                  </div>
                </div>
                )}
              </div>
            );
          })()}
        </form>
      </Card>
      ) : null}

      <Modal
        open={attendanceTest !== null}
        title={attendanceTest ? `Confirm attendance · ${attendanceTest.topic}` : 'Attendance'}
        onClose={() => setAttendanceTest(null)}
      >
        {attendanceTest ? (() => {
          const parts = [...(participantsByTest[attendanceTest.id] ?? [])].sort((a, b) =>
            comparePrnLast4(
              studentMap.get(a.student_id)?.roll_no ?? '',
              studentMap.get(b.student_id)?.roll_no ?? '',
            ),
          );
          const attByStudent = new Map(
            (attemptsByTest[attendanceTest.id] ?? []).map((att) => [att.student_id, att]),
          );
          const filteredParts = parts.filter((p) => {
            const sp = studentMap.get(p.student_id);
            const att = attByStudent.get(p.student_id);
            return matchesAttemptFilter(
              att,
              attemptFilter,
              studentSearch,
              att?.prn || sp?.roll_no || '',
              att?.student_name || sp?.full_name || p.student_id,
            );
          });
          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ fontSize: 13, color: 'var(--muted)' }}>
                Mark present students and click <strong>Confirm attendance & activate</strong>. Questions unlock only for present students once activated.
              </div>
              <AttemptFilterBar
                search={studentSearch}
                onSearch={setStudentSearch}
                filter={attemptFilter}
                onFilter={setAttemptFilter}
                includeNotStarted
              />
              <div className="sticky-table-wrap">
                <table className="compact-table">
                  <thead>
                    <tr>
                      <th>Present</th>
                      <th>Student</th>
                      <th>Status</th>
                      <th>First / Last active (IST)</th>
                      <th>Time per question</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredParts.map((p) => {
                      const sp = studentMap.get(p.student_id);
                      const checked = presentIds.includes(p.student_id);
                      const att = attByStudent.get(p.student_id);
                      const statusInfo = att ? formatAttemptStatus(att) : null;
                      const lastActiveIso = att
                        ? (att.last_heartbeat_at ?? att.submitted_at ?? att.started_at)
                        : null;
                      const qTimings = att
                        ? getAttemptQuestionTimings(att, attendanceTest.question_count)
                        : [];
                      return (
                        <tr key={p.id} style={{ verticalAlign: 'top' }}>
                          <td>
                            <input
                              type="checkbox"
                              aria-label={`Mark ${sp?.full_name ?? p.student_id} present`}
                              checked={checked}
                              onChange={() =>
                                setPresentIds((prev) =>
                                  prev.includes(p.student_id)
                                    ? prev.filter((id) => id !== p.student_id)
                                    : [...prev, p.student_id],
                                )
                              }
                            />
                          </td>
                          <td style={{ whiteSpace: 'nowrap' }}>
                            <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                              {att?.prn || sp?.roll_no || '—'}
                            </div>
                            <div style={{ fontWeight: 500 }}>
                              {att?.student_name || sp?.full_name || p.student_id}
                            </div>
                          </td>
                          <td>
                            {statusInfo ? (
                              <Chip tone={statusInfo.tone}>{statusInfo.label}</Chip>
                            ) : (
                              <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>Not started</span>
                            )}
                          </td>
                          <td className="mono" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>
                            {att ? (
                              <>
                                <div>1st: {formatShortIst(att.started_at)}</div>
                                <div style={{ color: 'var(--muted)' }}>
                                  Last: {formatShortIst(lastActiveIso)}
                                </div>
                              </>
                            ) : (
                              <span style={{ color: 'var(--muted)' }}>—</span>
                            )}
                          </td>
                          <td className="mono" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>
                            {qTimings.length === 0 ? (
                              <span style={{ color: 'var(--muted)' }}>—</span>
                            ) : (
                              qTimings.map((qt) => (
                                <div key={qt.idx} style={{ marginBottom: 2 }}>
                                  <strong>Q{qt.idx + 1}:</strong>{' '}
                                  {qt.durationSec !== null
                                    ? formatDurationSec(qt.durationSec)
                                    : qt.startedAt && !att?.submitted_at
                                      ? 'In progress'
                                      : '—'}
                                  {qt.startedAt ? (
                                    <span style={{ color: 'var(--muted)' }}>
                                      {' '}({formatTimeOnlyIst(qt.startedAt)}
                                      {qt.endedAt ? ` → ${formatTimeOnlyIst(qt.endedAt)}` : ''})
                                    </span>
                                  ) : null}
                                </div>
                              ))
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn" onClick={() => setAttendanceTest(null)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() => void confirmAttendanceAndActivate()}
                >
                  {busy ? 'Activating…' : 'Confirm attendance & activate'}
                </button>
              </div>
            </div>
          );
        })() : null}
      </Modal>

      <Modal
        open={addStudentTest !== null}
        title={addStudentTest ? `Add students · ${addStudentTest.topic}` : 'Add students'}
        onClose={() => setAddStudentTest(null)}
      >
        {addStudentTest ? (() => {
          const existingIds = new Set((participantsByTest[addStudentTest.id] ?? []).map((p) => p.student_id));
          const available = enrollments
            .filter((e) => !existingIds.has(e.student_id))
            .slice()
            .sort((a, b) =>
              comparePrnLast4(
                studentMap.get(a.student_id)?.roll_no ?? '',
                studentMap.get(b.student_id)?.roll_no ?? '',
              ),
            );
          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {available.length === 0 ? (
                <div style={{ fontSize: 13, color: 'var(--muted)' }}>All enrolled course students are already assigned.</div>
              ) : (
                <div style={{ maxHeight: '48vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {available.map((e) => {
                    const sp = studentMap.get(e.student_id);
                    const batchName = batches.find((b) => b.id === e.batch_id)?.name;
                    return (
                      <label key={e.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                        <input
                          type="checkbox"
                          checked={addStudentIds.includes(e.student_id)}
                          onChange={() =>
                            setAddStudentIds((prev) =>
                              prev.includes(e.student_id)
                                ? prev.filter((id) => id !== e.student_id)
                                : [...prev, e.student_id],
                            )
                          }
                        />
                        <span className="mono">{sp?.roll_no ?? '—'}</span>
                        <span>{sp?.full_name ?? e.student_id}</span>
                        {batchName ? <span style={{ fontSize: 11, color: 'var(--muted)' }}>({batchName})</span> : null}
                      </label>
                    );
                  })}
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn" onClick={() => setAddStudentTest(null)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy || addStudentIds.length === 0}
                  onClick={() => void addStudentsToTest()}
                >
                  {busy ? 'Adding…' : `Add ${addStudentIds.length} student(s)`}
                </button>
              </div>
            </div>
          );
        })() : null}
      </Modal>

      <Modal
        open={inspectCtx !== null}
        title={inspectCtx ? `Code inspect · ${inspectCtx.attempt.prn} · ${inspectCtx.attempt.student_name}` : 'Code inspect'}
        onClose={() => setInspectCtx(null)}
      >
        {inspectCtx ? (
          <form onSubmit={saveInspectGrade} style={{ display: 'flex', flexDirection: 'column', gap: 12, maxHeight: '76vh', overflowY: 'auto' }}>
            <Banner tone="info">
              Obtained coding marks: <strong>{inspectCtx.attempt.coding_score}</strong>. Override can only decrease marks (cannot increase).
            </Banner>
            {Object.entries(inspectCtx.attempt.answers ?? {}).map(([qid, ans]) => (
              <div key={qid} style={{ padding: 10, border: '1px solid var(--border)', borderRadius: 6 }}>
                <div className="mono" style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
                  {qid} · {ans.lang ?? '—'} · Visible {ans.visible_passed ?? 0}/{ans.visible_total ?? 0} · Hidden {ans.hidden_passed ?? 0}/{ans.hidden_total ?? 0} · Marks: {ans.marks_awarded ?? 0}
                </div>
                <pre
                  className="mono"
                  style={{
                    margin: 0,
                    padding: 12,
                    background: '#141413',
                    color: '#E8E6DF',
                    border: '1px solid #2C2B28',
                    borderRadius: 6,
                    fontSize: 12.5,
                    lineHeight: 1.55,
                    overflowX: 'auto',
                    maxHeight: 240,
                  }}
                >
                  {ans.code ?? '// No code submitted'}
                </pre>
              </div>
            ))}
            {Object.keys(inspectCtx.attempt.answers ?? {}).length === 0 ? (
              <div style={{ fontSize: 13, color: 'var(--muted)' }}>No code submissions recorded yet.</div>
            ) : null}

            <div className="grid-2">
              <label className="field-label">
                Override coding marks (max {inspectCtx.attempt.coding_score}, decrease only)
                <input
                  type="number"
                  step="0.5"
                  min={0}
                  max={inspectCtx.attempt.coding_score}
                  className="field mono"
                  value={gradeOverride}
                  onChange={(e) => setGradeOverride(e.target.value)}
                  placeholder="Leave blank to keep obtained"
                />
              </label>
              <label className="field-label">
                Viva marks (0 – {inspectCtx.test.viva_marks})
                <input
                  type="number"
                  step="0.5"
                  min={0}
                  max={inspectCtx.test.viva_marks}
                  disabled={inspectCtx.test.viva_marks === 0}
                  className="field mono"
                  value={gradeViva}
                  onChange={(e) => setGradeViva(e.target.value)}
                />
              </label>
            </div>
            <label className="field-label">
              Override / inspection remark
              <input className="field" value={gradeReason} onChange={(e) => setGradeReason(e.target.value)} placeholder="Optional remark" />
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
              <input type="checkbox" checked={gradeApprove} onChange={(e) => setGradeApprove(e.target.checked)} />
              Approve student code & marks
            </label>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn" onClick={() => setInspectCtx(null)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? 'Saving…' : 'Save inspection & marks'}
              </button>
            </div>
          </form>
        ) : null}
      </Modal>

      {liveInspectAttemptId && selectedTest ? (() => {
        const liveAtt = (attemptsByTest[selectedTest.id] ?? []).find((x) => x.id === liveInspectAttemptId) ?? null;
        if (!liveAtt) return null;
        const breaches = liveInsightEvents.filter((ev) => ev.level === 'S1' || ev.level === 'S2' || ev.level === 'S3');
        const ansEntries = Object.entries(liveAtt.answers ?? {});
        const isLockedByFlags = Boolean(liveAtt.auto_submitted_breach || liveAtt.active_hold_rule);
        const refreshLiveInsights = async () => {
          void fetchTests();
          setLiveInsightLoading(true);
          const { data } = await supabase
            .from('proctor_events')
            .select('id, instant_attempt_id, rule_id, level, detail, duration_sec, at')
            .eq('instant_attempt_id', liveAtt.id)
            .order('at', { ascending: false })
            .limit(200);
          setLiveInsightEvents((data as InstantProctorEventRow[]) ?? []);
          setLiveInsightLoading(false);
        };
        return (
          <Modal
            open
            title={`Live insights · ${liveAtt.student_name} (${liveAtt.prn})`}
            onClose={() => {
              setLiveInspectAttemptId(null);
              setLiveInsightEvents([]);
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14, maxHeight: '76vh', overflowY: 'auto' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                {(() => {
                  const sInfo = formatAttemptStatus(liveAtt);
                  return <Chip tone={sInfo.tone}>{sInfo.label}</Chip>;
                })()}
                <Chip tone={(liveAtt.warning_count ?? 0) > 0 || breaches.length > 0 ? 'warn' : 'good'}>
                  Flags: {Math.max(liveAtt.warning_count ?? 0, breaches.length)}
                </Chip>
                <Chip tone="neutral">Integrity: {Math.round(liveAtt.integrity_score ?? 100)}/100</Chip>
                <Chip tone="neutral">Coding score: {liveAtt.coding_score}/{selectedTest.total_marks}</Chip>
                <button type="button" className="btn field-sm" disabled={liveInsightLoading} onClick={() => void refreshLiveInsights()}>
                  {liveInsightLoading ? 'Refreshing…' : 'Refresh'}
                </button>
              </div>
              <div className="mono" style={{ fontSize: 11.5, color: 'var(--muted)', display: 'flex', flexWrap: 'wrap', gap: 14 }}>
                <span>First logged in: {liveAtt.started_at ? formatDateTimeIst(liveAtt.started_at) : '—'}</span>
                <span>Last active: {formatDateTimeIst(liveAtt.last_heartbeat_at ?? liveAtt.submitted_at ?? liveAtt.started_at)}</span>
                {liveAtt.submitted_at ? <span>Submitted: {formatDateTimeIst(liveAtt.submitted_at)}</span> : null}
              </div>

              {breaches.length > 0 ? (
                <Banner tone="err">
                  {breaches.length} proctor breach{breaches.length === 1 ? '' : 'es'} detected ({breaches.map((b) => b.rule_id).join(', ')}).
                </Banner>
              ) : null}

              <div>
                <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>
                  Code typed & test cases passed ({ansEntries.length} question{ansEntries.length === 1 ? '' : 's'})
                </div>
                {ansEntries.length === 0 ? (
                  <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
                    No code typed or test runs recorded yet.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {ansEntries.map(([qid, ans], idx) => {
                      const qMeta = (selectedTest.questions ?? []).find((q) => q.id === qid);
                      return (
                        <div key={qid} style={{ border: '1px solid var(--border)', borderRadius: 6, padding: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                            <strong style={{ fontSize: 13 }}>
                              Q{idx + 1}: {qMeta?.title ?? qid}
                            </strong>
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                              <Chip tone="neutral">{(ans.lang ?? 'c').toUpperCase()}</Chip>
                              <Chip tone={(ans.visible_passed ?? 0) > 0 ? 'good' : 'neutral'}>
                                Visible: {ans.visible_passed ?? 0}/{ans.visible_total ?? selectedTest.visible_count}
                              </Chip>
                              <Chip tone={(ans.hidden_passed ?? 0) > 0 ? 'good' : 'neutral'}>
                                Hidden: {ans.hidden_passed ?? 0}/{ans.hidden_total ?? selectedTest.hidden_count}
                              </Chip>
                              <Chip tone="neutral">Marks: {ans.marks_awarded ?? 0}</Chip>
                            </div>
                          </div>
                          <pre
                            className="mono"
                            style={{
                              margin: 0,
                              padding: 10,
                              borderRadius: 6,
                              background: '#141413',
                              color: '#E8E6DF',
                              fontSize: 12,
                              maxHeight: 220,
                              overflow: 'auto',
                              whiteSpace: 'pre-wrap',
                            }}
                          >
                            {ans.code?.trim() ? ans.code : '// No code typed yet'}
                          </pre>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div>
                <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>
                  Student proctor log & breaches ({liveInsightEvents.length})
                </div>
                {liveInsightLoading && liveInsightEvents.length === 0 ? (
                  <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>Loading proctor events…</div>
                ) : liveInsightEvents.length === 0 ? (
                  <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>No proctor events logged for this student.</div>
                ) : (
                  <table>
                    <thead>
                      <tr>
                        <th>Time</th>
                        <th>Rule</th>
                        <th>Level</th>
                        <th>Detail</th>
                      </tr>
                    </thead>
                    <tbody>
                      {liveInsightEvents.map((ev) => (
                        <tr key={ev.id}>
                          <td className="mono">{formatDateTimeIst(ev.at)}</td>
                          <td className="mono">{ev.rule_id}</td>
                          <td><Chip tone={ev.level === 'S2' || ev.level === 'S3' ? 'bad' : ev.level === 'S1' ? 'warn' : 'neutral'}>{ev.level}</Chip></td>
                          <td>{ev.detail}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
                {(isLockedByFlags || Boolean(liveAtt.submitted_at) || (liveAtt.locked_idx?.length ?? 0) > 0) && !liveAtt.cheating_marked && selectedTest.status === 'active' ? (
                  <button
                    type="button"
                    className="btn btn-primary field-sm"
                    disabled={busy}
                    onClick={() => void allowContinueAttempt(liveAtt.id, liveAtt.prn)}
                  >
                    Allow to continue
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn field-sm"
                  disabled={busy || Boolean(liveAtt.cheating_marked)}
                  onClick={() => void markCheatingAndTerminate(liveAtt.id, liveAtt.prn)}
                >
                  Mark cheating & terminate
                </button>
                <button type="button" className="btn btn-primary field-sm" onClick={() => setLiveInspectAttemptId(null)}>
                  Close
                </button>
              </div>
            </div>
          </Modal>
        );
      })() : null}

      <Modal
        open={reportCtx !== null}
        title={
          reportCtx
            ? `${reportCtx.kind === 'attendance' ? 'Attendance report' : 'Marks report'} · ${reportCtx.test.topic}`
            : 'Report'
        }
        onClose={() => setReportCtx(null)}
        printable
      >
        {reportCtx ? (() => {
          const rTest = reportCtx.test;
          const rParts = participantsByTest[rTest.id] ?? [];
          const rApprovedIds = new Set(
            rParts.filter((p) => (p.approval_status ?? 'approved') === 'approved').map((p) => p.student_id),
          );
          const allAttempts = attemptsByTest[rTest.id] ?? [];
          const rows = allAttempts
            .filter((a) => rParts.length === 0 || rApprovedIds.has(a.student_id))
            .slice()
            .sort((a, b) => comparePrnLast4(a.prn, b.prn));
          const attByStudent = new Map(allAttempts.map((a) => [a.student_id, a]));
          const attendanceRows: AttendanceReportRow[] = rParts
            .filter((p) => (p.approval_status ?? 'approved') === 'approved')
            .map((p) => {
              const prof = studentProfiles.find((s) => s.id === p.student_id);
              const att = attByStudent.get(p.student_id);
              const batch = batches.find((b) => b.id === p.batch_id);
              const statusInfo = att ? formatAttemptStatus(att) : null;
              return {
                student_id: p.student_id,
                prn: att?.prn || prof?.roll_no || '—',
                student_name: att?.student_name || prof?.full_name || prof?.email || 'Student',
                batch_name: batch?.name ?? '—',
                attendance_status: p.attendance_status,
                started_at: att?.started_at ?? null,
                submitted_at: att?.submitted_at ?? null,
                attempt_status_label: statusInfo?.label,
                attempt_status_tone: statusInfo?.tone,
                first_active_at: att?.started_at ?? null,
                last_active_at: att
                  ? (att.last_heartbeat_at ?? att.submitted_at ?? att.started_at)
                  : null,
                question_timings: att ? getAttemptQuestionTimings(att, rTest.question_count) : [],
              };
            })
            .sort((a, b) => comparePrnLast4(a.prn, b.prn));
          const generatedAt = formatDateTimeIst(new Date().toISOString());
          const conductedAt = rTest.conducted_at ? formatDateTimeIst(rTest.conducted_at) : '—';
          const facultyName = profile?.full_name ?? 'Course Faculty';
          const universityName = institution?.name ?? 'University';
          return (
            <div className="printable-report-scroll" style={{ display: 'flex', flexDirection: 'column', gap: 12, maxHeight: '76vh', overflowY: 'auto' }}>
              <div className="no-print" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className={reportCtx.kind === 'marks' ? 'btn btn-primary field-sm' : 'btn field-sm'}
                  onClick={() => setReportCtx({ test: rTest, kind: 'marks' })}
                >
                  Marks report
                </button>
                <button
                  type="button"
                  className={reportCtx.kind === 'attendance' ? 'btn btn-primary field-sm' : 'btn field-sm'}
                  onClick={() => setReportCtx({ test: rTest, kind: 'attendance' })}
                >
                  Attendance report
                </button>
              </div>
              {reportCtx.kind === 'attendance' ? (
                <InstantTestAttendanceReport
                  universityName={universityName}
                  departmentName={departmentName}
                  facultyName={facultyName}
                  course={course}
                  testTopic={rTest.topic}
                  testCode={rTest.test_code}
                  conductedAt={conductedAt}
                  generatedAt={generatedAt}
                  rows={attendanceRows}
                />
              ) : (
                <InstantTestPerformanceReport
                  universityName={universityName}
                  departmentName={departmentName}
                  facultyName={facultyName}
                  course={course}
                  test={rTest}
                  outcomes={outcomes}
                  institution={institution}
                  attempts={rows}
                  conductedAt={conductedAt}
                  generatedAt={generatedAt}
                />
              )}
              <div className="no-print" style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 4, flexWrap: 'wrap' }}>
                <button type="button" className="btn" onClick={() => setReportCtx(null)}>
                  Close
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    const safeCode = rTest.test_code.replace(/[^A-Za-z0-9_-]+/g, '_');
                    if (reportCtx.kind === 'attendance') {
                      downloadCsv(
                        `${course.code}_${safeCode}_attendance.csv`,
                        [
                          '#',
                          'PRN',
                          'Student Name',
                          'Batch',
                          'Attendance',
                          'Attempt Status',
                          'First Active (IST)',
                          'Last Active (IST)',
                          'Time Per Question',
                          'Submitted (IST)',
                        ],
                        attendanceRows.map((r, i) => [
                          i + 1,
                          r.prn,
                          r.student_name,
                          r.batch_name,
                          r.attendance_status,
                          r.attempt_status_label ?? 'Not started',
                          r.first_active_at ? formatDateTimeIst(r.first_active_at) : '',
                          r.last_active_at ? formatDateTimeIst(r.last_active_at) : '',
                          (r.question_timings ?? [])
                            .map((qt) =>
                              `Q${qt.idx + 1}: ${
                                qt.durationSec !== null ? formatDurationSec(qt.durationSec) : '—'
                              }${qt.startedAt ? ` (${formatTimeOnlyIst(qt.startedAt)}${qt.endedAt ? ` -> ${formatTimeOnlyIst(qt.endedAt)}` : ''})` : ''}`,
                            )
                            .join(' | '),
                          r.submitted_at ? formatDateTimeIst(r.submitted_at) : '',
                        ]),
                      );
                    } else {
                      downloadCsv(
                        `${course.code}_${safeCode}_marks.csv`,
                        ['#', 'PRN', 'Student Name', 'Status', 'Coding Score', 'Pre-test', 'Viva', 'Total Marks'],
                        rows.map((a, i) => [
                          i + 1,
                          a.prn,
                          a.student_name,
                          formatAttemptStatus(a).label,
                          a.coding_override_score ?? a.coding_score ?? 0,
                          a.pretest_score ?? 0,
                          a.viva_score ?? 0,
                          a.total_score ?? 0,
                        ]),
                      );
                    }
                  }}
                >
                  Export CSV
                </button>
                <button type="button" className="btn btn-primary" onClick={() => window.print()}>
                  Print {reportCtx.kind === 'attendance' ? 'attendance' : 'marks'} report
                </button>
              </div>
            </div>
          );
        })() : null}
      </Modal>

      <Modal
        open={reopenSourceTest !== null}
        title={reopenSourceTest ? `Reopen as new test · ${reopenSourceTest.topic}` : 'Reopen test'}
        onClose={() => setReopenSourceTest(null)}
      >
        {reopenSourceTest ? (() => {
          const origAttempts = attemptsByTest[reopenSourceTest.id] ?? [];
          const origAttemptedIds = new Set(origAttempts.map((a) => a.student_id));
          const rq = reopenStudentSearch.trim().toLowerCase();
          const enrolledList = enrollments
            .map((enr) => {
              const sp = studentMap.get(enr.student_id);
              const batchObj = batches.find((b) => b.id === enr.batch_id);
              return {
                studentId: enr.student_id,
                roll: sp?.roll_no ?? '—',
                name: sp?.full_name ?? enr.student_id,
                batchName: batchObj?.name ?? '',
                tookOriginal: origAttemptedIds.has(enr.student_id),
              };
            })
            .sort((a, b) => comparePrnLast4(a.roll, b.roll));
          const filteredStudents = rq
            ? enrolledList.filter(
                (s) =>
                  s.roll.toLowerCase().includes(rq) ||
                  s.name.toLowerCase().includes(rq) ||
                  s.batchName.toLowerCase().includes(rq),
              )
            : enrolledList;

          return (
            <form onSubmit={(e) => void submitReopenAsNew(e)} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
                Creates a <strong>brand new test</strong> (new join code, fresh attendance defaulting to absent, and separate reports).
                The completed test (<span className="mono">{reopenSourceTest.test_code}</span>) will remain unchanged.
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 12, fontWeight: 600 }}>Reactivate for</div>
                <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 13 }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <input
                      type="radio"
                      name="reopenScope"
                      checked={reopenScope === 'batch'}
                      onChange={() => setReopenScope('batch')}
                    />
                    Current batch(es)
                  </label>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <input
                      type="radio"
                      name="reopenScope"
                      checked={reopenScope === 'class'}
                      onChange={() => setReopenScope('class')}
                    />
                    Whole class ({enrollments.length})
                  </label>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <input
                      type="radio"
                      name="reopenScope"
                      checked={reopenScope === 'students'}
                      onChange={() => setReopenScope('students')}
                    />
                    Selected students
                  </label>
                </div>
              </div>

              {reopenScope === 'batch' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 10, border: '1px solid var(--border)', borderRadius: 6 }}>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                    Includes all students currently enrolled in the selected batch(es) (both previous takers and newly added students).
                  </div>
                  <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 13 }}>
                    {batches.map((b) => {
                      const count = enrollments.filter((e) => e.batch_id === b.id).length;
                      const checked = reopenBatchIds.includes(b.id);
                      return (
                        <label key={b.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setReopenBatchIds((prev) =>
                                prev.includes(b.id) ? prev.filter((id) => id !== b.id) : [...prev, b.id],
                              )
                            }
                          />
                          {b.name} ({count})
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              {reopenScope === 'students' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 10, border: '1px solid var(--border)', borderRadius: 6 }}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <input
                      type="search"
                      className="field field-sm"
                      placeholder="Search roll no, name, or batch…"
                      value={reopenStudentSearch}
                      onChange={(e) => setReopenStudentSearch(e.target.value)}
                      style={{ flex: 1, minWidth: 180 }}
                    />
                    <button
                      type="button"
                      className="btn field-sm"
                      onClick={() => setReopenStudentIds(filteredStudents.map((s) => s.studentId))}
                    >
                      Select all
                    </button>
                    <button
                      type="button"
                      className="btn field-sm"
                      onClick={() => setReopenStudentIds([])}
                    >
                      Clear
                    </button>
                  </div>
                  <div style={{ maxHeight: '32vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {filteredStudents.map((s) => {
                      const checked = reopenStudentIds.includes(s.studentId);
                      return (
                        <label key={s.studentId} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setReopenStudentIds((prev) =>
                                prev.includes(s.studentId)
                                  ? prev.filter((id) => id !== s.studentId)
                                  : [...prev, s.studentId],
                              )
                            }
                          />
                          <span className="mono">{s.roll}</span>
                          <span>{s.name}</span>
                          {s.batchName ? <span style={{ color: 'var(--muted)' }}>({s.batchName})</span> : null}
                          {s.tookOriginal ? <Chip tone="neutral">Took original</Chip> : null}
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 4 }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                  <input
                    type="checkbox"
                    checked={reopenActivateNow}
                    onChange={(e) => setReopenActivateNow(e.target.checked)}
                  />
                  Activate immediately (unchecked = schedule for later)
                </label>
                {!reopenActivateNow && (
                  <label className="field-label">
                    Schedule date &amp; time
                    <input
                      type="datetime-local"
                      className="field field-sm"
                      value={reopenScheduledAt}
                      onChange={(e) => setReopenScheduledAt(e.target.value)}
                      required
                    />
                  </label>
                )}
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn" onClick={() => setReopenSourceTest(null)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  {busy ? 'Creating…' : reopenActivateNow ? 'Reopen & activate now' : 'Schedule reopened test'}
                </button>
              </div>
            </form>
          );
        })() : null}
      </Modal>

      <Modal
        open={editScheduledTest !== null}
        title={editScheduledTest ? `Edit scheduled test · ${editScheduledTest.test_code}` : 'Edit scheduled test'}
        onClose={() => setEditScheduledTest(null)}
      >
        {editScheduledTest ? (
          <form onSubmit={(e) => void saveEditScheduledTest(e)} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <label className="field-label">
              Topic / Title
              <input
                type="text"
                className="field field-sm"
                value={editTopic}
                onChange={(e) => setEditTopic(e.target.value)}
                required
              />
            </label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <label className="field-label">
                Scheduled date &amp; time
                <input
                  type="datetime-local"
                  className="field field-sm"
                  value={editScheduledAt}
                  onChange={(e) => setEditScheduledAt(e.target.value)}
                />
              </label>
              <label className="field-label">
                Duration (minutes)
                <input
                  type="number"
                  min={1}
                  max={360}
                  className="field field-sm mono"
                  value={editDuration}
                  onChange={(e) => setEditDuration(Math.max(1, Number(e.target.value) || 60))}
                />
              </label>
            </div>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
              <input
                type="checkbox"
                checked={editIsScheduledExam}
                onChange={(e) => setEditIsScheduledExam(e.target.checked)}
              />
              Count in CO Attainment (Scheduled FA / Model / End-Sem)
            </label>
            {editIsScheduledExam && (
              <label className="field-label">
                Scheduled exam key
                <select
                  className="field field-sm mono"
                  value={editScheduledExamKey}
                  onChange={(e) => setEditScheduledExamKey(e.target.value)}
                >
                  <option value="">Select scheduled key…</option>
                  {scheduledBlueprints.map((bp) => (
                    <option key={bp.key} value={bp.key}>
                      {bp.key} · {bp.label} ({bp.marks} marks)
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
              <button type="button" className="btn" onClick={() => setEditScheduledTest(null)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? 'Saving…' : 'Save changes'}
              </button>
            </div>
          </form>
        ) : null}
      </Modal>
    </div>
  );
}
