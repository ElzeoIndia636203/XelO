export type AssignmentKind = 'assignment' | 'class_test' | 'assessment';

export interface AssignmentQuestionDraft {
  id: string;
  prompt: string;
  max_marks: number;
}

export interface AssignmentGateInput {
  kind: AssignmentKind;
  due_at: string | null;
  allow_late_submission?: boolean;
  class_test_active?: boolean;
  active?: boolean;
}

export type SubmissionGateStatus =
  | 'open'
  | 'late_allowed'
  | 'closed'
  | 'class_test_inactive'
  | 'archived';

export interface SubmissionGateResult {
  canSubmit: boolean;
  status: SubmissionGateStatus;
  isLate: boolean;
  reason: string | null;
}

/**
 * Computes whether a student can currently submit to an Assignment or Class Test,
 * and whether the submission should be flagged as late.
 */
export function evaluateSubmissionGate(
  assignment: AssignmentGateInput,
  nowMs: number = Date.now(),
): SubmissionGateResult {
  if (assignment.active === false) {
    return {
      canSubmit: false,
      status: 'archived',
      isLate: false,
      reason: 'This task is no longer accepting submissions.',
    };
  }

  if (assignment.kind === 'class_test' && !assignment.class_test_active) {
    return {
      canSubmit: false,
      status: 'class_test_inactive',
      isLate: false,
      reason: 'Class test is not activated yet. You can submit once faculty activates it in class.',
    };
  }

  if (!assignment.due_at) {
    return { canSubmit: true, status: 'open', isLate: false, reason: null };
  }

  const dueMs = Date.parse(assignment.due_at);
  if (!Number.isFinite(dueMs) || nowMs <= dueMs) {
    return { canSubmit: true, status: 'open', isLate: false, reason: null };
  }

  if (assignment.allow_late_submission) {
    return {
      canSubmit: true,
      status: 'late_allowed',
      isLate: true,
      reason: 'Due date has passed. Late submission is enabled and will be recorded as late.',
    };
  }

  return {
    canSubmit: false,
    status: 'closed',
    isLate: true,
    reason: 'Due date has passed and late submissions are closed.',
  };
}

/**
 * Normalizes questions for graded vs ungraded assignments/class tests.
 * Ungraded tasks hide marks and store max_marks = 0 across all rows.
 */
export function sanitizeAssignmentQuestions(
  questions: readonly AssignmentQuestionDraft[],
  graded: boolean,
): { questions: AssignmentQuestionDraft[]; totalMarks: number } {
  const cleaned: AssignmentQuestionDraft[] = [];
  for (let i = 0; i < questions.length; i++) {
    const q = questions.at(i);
    if (!q) continue;
    const prompt = q.prompt.trim();
    if (!prompt) continue;
    const rawMarks = Number(q.max_marks);
    const maxMarks = graded && Number.isFinite(rawMarks) ? Math.max(0, Math.round(rawMarks * 100) / 100) : 0;
    cleaned.push({
      id: q.id || `q${cleaned.length + 1}`,
      prompt,
      max_marks: maxMarks,
    });
  }
  const totalMarks = graded
    ? Math.round(cleaned.reduce((sum, item) => sum + item.max_marks, 0) * 100) / 100
    : 0;
  return { questions: cleaned, totalMarks };
}

/**
 * Computes total awarded marks across questions, clamping each entry between 0 and max_marks.
 */
export function computeEvaluationTotal(
  questions: readonly AssignmentQuestionDraft[],
  marksMap: Readonly<Record<string, number>>,
  graded: boolean,
): number {
  if (!graded) return 0;
  let total = 0;
  for (const q of questions) {
    const raw = Number(marksMap[q.id] ?? 0);
    if (!Number.isFinite(raw)) continue;
    const clamped = Math.max(0, q.max_marks > 0 ? Math.min(q.max_marks, raw) : raw);
    total += clamped;
  }
  return Math.round(total * 100) / 100;
}

/**
 * Validates allowed question paper attachment extensions (.pdf, .doc, .docx) up to 10 MB.
 */
export function isAllowedQuestionDocument(file: { name: string; size: number }): {
  ok: boolean;
  error?: string;
} {
  const lower = file.name.trim().toLowerCase();
  const validExt = lower.endsWith('.pdf') || lower.endsWith('.doc') || lower.endsWith('.docx');
  if (!validExt) {
    return { ok: false, error: 'Upload a PDF or Word document (.pdf, .doc, .docx).' };
  }
  if (file.size <= 0) {
    return { ok: false, error: 'Selected file is empty.' };
  }
  if (file.size > 10 * 1024 * 1024) {
    return { ok: false, error: 'Question document must be 10 MB or smaller.' };
  }
  return { ok: true };
}
