import { describe, expect, it } from 'vitest';
import {
  computeEvaluationTotal,
  evaluateSubmissionGate,
  isAllowedQuestionDocument,
  sanitizeAssignmentQuestions,
} from '../../src/lib/logic/assignments';

describe('assignments logic', () => {
  it('blocks inactive class tests and allows active ones within deadline', () => {
    const now = Date.parse('2026-12-12T10:00:00Z');
    const dueFuture = '2026-12-12T12:00:00Z';

    const inactive = evaluateSubmissionGate(
      { kind: 'class_test', due_at: dueFuture, class_test_active: false },
      now,
    );
    expect(inactive.canSubmit).toBe(false);
    expect(inactive.status).toBe('class_test_inactive');

    const active = evaluateSubmissionGate(
      { kind: 'class_test', due_at: dueFuture, class_test_active: true },
      now,
    );
    expect(active.canSubmit).toBe(true);
    expect(active.status).toBe('open');
    expect(active.isLate).toBe(false);
  });

  it('closes submissions after due_at when allow_late_submission is false', () => {
    const duePast = '2026-12-12T09:00:00Z';
    const now = Date.parse('2026-12-12T10:00:00Z');

    const closed = evaluateSubmissionGate(
      { kind: 'assignment', due_at: duePast, allow_late_submission: false },
      now,
    );
    expect(closed.canSubmit).toBe(false);
    expect(closed.status).toBe('closed');
    expect(closed.isLate).toBe(true);
  });

  it('permits late submission and marks isLate when allow_late_submission is true', () => {
    const duePast = '2026-12-12T09:00:00Z';
    const now = Date.parse('2026-12-12T10:00:00Z');

    const late = evaluateSubmissionGate(
      { kind: 'assignment', due_at: duePast, allow_late_submission: true },
      now,
    );
    expect(late.canSubmit).toBe(true);
    expect(late.status).toBe('late_allowed');
    expect(late.isLate).toBe(true);
  });

  it('strips marks for ungraded assignments and totals marks for graded ones', () => {
    const draft = [
      { id: 'q1', prompt: 'Explain binary search', max_marks: 5 },
      { id: 'q2', prompt: '   ', max_marks: 5 },
      { id: 'q3', prompt: 'Implement DFS', max_marks: 10 },
    ];

    const ungraded = sanitizeAssignmentQuestions(draft, false);
    expect(ungraded.questions).toHaveLength(2);
    expect(ungraded.questions.every((q) => q.max_marks === 0)).toBe(true);
    expect(ungraded.totalMarks).toBe(0);

    const graded = sanitizeAssignmentQuestions(draft, true);
    expect(graded.questions).toHaveLength(2);
    expect(graded.totalMarks).toBe(15);
  });

  it('clamps evaluated marks per question and sums total accurately', () => {
    const qs = [
      { id: 'q1', prompt: 'Q1', max_marks: 5 },
      { id: 'q2', prompt: 'Q2', max_marks: 10 },
    ];
    expect(computeEvaluationTotal(qs, { q1: 8, q2: 7.5 }, true)).toBe(12.5);
    expect(computeEvaluationTotal(qs, { q1: -2, q2: 10 }, true)).toBe(10);
    expect(computeEvaluationTotal(qs, { q1: 5, q2: 10 }, false)).toBe(0);
  });

  it('validates PDF and Word question paper uploads', () => {
    expect(isAllowedQuestionDocument({ name: 'paper.pdf', size: 5000 }).ok).toBe(true);
    expect(isAllowedQuestionDocument({ name: 'paper.docx', size: 5000 }).ok).toBe(true);
    expect(isAllowedQuestionDocument({ name: 'script.exe', size: 5000 }).ok).toBe(false);
    expect(isAllowedQuestionDocument({ name: 'empty.pdf', size: 0 }).ok).toBe(false);
  });
});
