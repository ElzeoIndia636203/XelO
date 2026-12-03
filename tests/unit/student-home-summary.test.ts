import { describe, expect, it } from 'vitest';
import { attendancePct, internalOutOf100, sessionMarks } from '../../src/lib/logic/rubric';
import type { StudentHomeSummary } from '../../src/app/pages/student/StudentHomePage';

describe('student_home_summary rubric parity', () => {
  it('produces identical internal scores and attendance percentages as the legacy select(*) shape', () => {
    const rubric = { att: 10, pre: 5, post: 5, vis: 10, hid: 10, viva: 10 };

    const legacy = {
      sessions: [{ id: 's1', course_id: 'c1', n: 1, status: 'conducted' }],
      sessionRuns: [{ id: 'r1', session_id: 's1', batch_id: 'b1', attendance_done: true }],
      attendance: [{ id: 'a1', session_run_id: 'r1', student_id: 'u1', state: 'present' as const }],
      attempts: [
        { id: 't1', session_id: 's1', bank: 'pre' as const, score: 4 },
        { id: 't2', session_id: 's1', bank: 'post' as const, score: 5 },
      ],
      vivas: [{ id: 'v1', session_id: 's1', marks: 8 }],
      sessionQuestions: [{ id: 'sq1', session_id: 's1', question_id: 'q1' }],
      submissions: [
        {
          id: 'sub1',
          question_id: 'q1',
          code: 'int main() { return 0; }',
          visible_passed: 2,
          visible_total: 2,
          hidden_passed: 3,
          hidden_total: 3,
        },
      ],
    };

    const summary: Pick<
      StudentHomeSummary,
      'sessions' | 'sessionRuns' | 'attendance' | 'attempts' | 'vivas' | 'sessionQuestions' | 'submissions'
    > = {
      sessions: [{ id: 's1', course_id: 'c1', n: 1, topic: 'Loops', status: 'conducted', scheduled_date: '2026-12-01' }],
      sessionRuns: [{ id: 'r1', session_id: 's1', batch_id: 'b1', attendance_done: true }],
      attendance: [{ session_run_id: 'r1', state: 'present' }],
      attempts: [
        { session_id: 's1', bank: 'pre', score: 4, submitted_at: '2026-12-01T10:00:00Z' },
        { session_id: 's1', bank: 'post', score: 5, submitted_at: '2026-12-01T11:00:00Z' },
      ],
      vivas: [{ session_id: 's1', marks: 8 }],
      sessionQuestions: [{ session_id: 's1', question_id: 'q1' }],
      submissions: [{ question_id: 'q1', mode: 'submit', visible_passed: 2, visible_total: 2, hidden_passed: 3, hidden_total: 3 }],
    };

    const computeFrom = (src: typeof legacy | typeof summary) => {
      const totals = src.sessions.map((sess) => {
        const sRun = src.sessionRuns.find((r) => r.session_id === sess.id);
        const att = sRun ? src.attendance.find((a) => a.session_run_id === sRun.id)?.state ?? null : null;
        const pre = src.attempts.find((a) => a.session_id === sess.id && a.bank === 'pre');
        const post = src.attempts.find((a) => a.session_id === sess.id && a.bank === 'post');
        const viva = src.vivas.find((v) => v.session_id === sess.id);
        const sQs = src.sessionQuestions.filter((sq) => sq.session_id === sess.id);
        const qInputs = sQs.map((sq) => {
          const subs = src.submissions.filter((sub) => sub.question_id === sq.question_id);
          return {
            visPassed: Math.max(0, ...subs.map((x) => x.visible_passed)),
            visTotal: Math.max(2, ...subs.map((x) => x.visible_total)),
            hidPassed: Math.max(0, ...subs.map((x) => x.hidden_passed)),
            hidTotal: Math.max(3, ...subs.map((x) => x.hidden_total)),
          };
        });
        return sessionMarks(
          {
            attendance: att,
            preCorrect: pre?.score ?? 0,
            postCorrect: post?.score ?? 0,
            questions: qInputs,
            viva: Number(viva?.marks ?? 0),
          },
          rubric,
        ).total;
      });
      return {
        internalScore: internalOutOf100(totals),
        attScore: attendancePct(src.attendance.map((a) => a.state)),
      };
    };

    expect(computeFrom(summary)).toEqual(computeFrom(legacy));
  });
});
