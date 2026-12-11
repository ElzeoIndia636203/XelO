import { describe, expect, it } from 'vitest';
import {
  getSessionDraftGate,
  isSessionCompletedForPrep,
  isTransientJudgeFailure,
  overlaps,
} from '../../src/lib/logic/flows';

describe('lab prep sequential session gating & failure classification', () => {
  const sessions = [
    { id: 's1', n: 1 },
    { id: 's2', n: 2 },
    { id: 's3', n: 3 },
  ];

  it('unlocks S1 by default and locks S2 until S1 has 2 valid picked questions', () => {
    const questions = [
      { id: 'q1', session_id: 's1', valid: true },
      { id: 'q2', session_id: 's1', valid: false },
    ];
    const picked = [
      { session_id: 's1', question_id: 'q1' },
    ];

    expect(getSessionDraftGate(sessions[0]!, sessions, questions, picked).locked).toBe(false);
    expect(isSessionCompletedForPrep(sessions[0]!, questions, picked)).toBe(false);

    const s2Gate = getSessionDraftGate(sessions[1]!, sessions, questions, picked);
    expect(s2Gate.locked).toBe(true);
    expect(s2Gate.blockingSessionN).toBe(1);
    expect(s2Gate.reason).toContain('S1');
  });

  it('keeps S2 locked if 2 questions are picked on S1 but one fails validation', () => {
    const questions = [
      { id: 'q1', session_id: 's1', valid: true },
      { id: 'q2', session_id: 's1', valid: false },
    ];
    const picked = [
      { session_id: 's1', question_id: 'q1' },
      { session_id: 's1', question_id: 'q2' },
    ];
    expect(isSessionCompletedForPrep(sessions[0]!, questions, picked)).toBe(false);
    expect(getSessionDraftGate(sessions[1]!, sessions, questions, picked).locked).toBe(true);
  });

  it('unlocks S2 once S1 has 2 validated picked questions, while S3 waits on S2', () => {
    const questions = [
      { id: 'q1', session_id: 's1', valid: true },
      { id: 'q2', session_id: 's1', valid: true },
    ];
    const picked = [
      { session_id: 's1', question_id: 'q1' },
      { session_id: 's1', question_id: 'q2' },
    ];
    expect(isSessionCompletedForPrep(sessions[0]!, questions, picked)).toBe(true);
    expect(getSessionDraftGate(sessions[1]!, sessions, questions, picked).locked).toBe(false);

    const s3Gate = getSessionDraftGate(sessions[2]!, sessions, questions, picked);
    expect(s3Gate.locked).toBe(true);
    expect(s3Gate.blockingSessionN).toBe(2);
  });

  it('distinguishes transient rate limits (429) from real code/test-case failures', () => {
    expect(isTransientJudgeFailure('c failed case 1: judge_http_429')).toBe(true);
    expect(isTransientJudgeFailure('judge_unavailable')).toBe(true);
    expect(isTransientJudgeFailure('c failed hidden case 4: wrong_answer')).toBe(false);
    expect(isTransientJudgeFailure('python failed case 1: runtime_error')).toBe(false);
  });

  it('detects bank overlaps cleanly and clears once colliding stems are replaced', () => {
    const pre = [{ id: 'p1', stem: 'Which function reads a line of text from user input?' }];
    const postWithOverlap = [{ id: 'q1', stem: 'Which function reads a line of text from user?' }];
    expect(overlaps(pre, postWithOverlap).length).toBe(1);

    const postReplaced = [{ id: 'q1', stem: 'What is the output of print(type(42)) in Python?' }];
    expect(overlaps(pre, postReplaced).length).toBe(0);
  });
});
