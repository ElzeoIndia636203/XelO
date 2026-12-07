import { describe, expect, it } from 'vitest';
import {
  computeClockOffsetMs,
  computeQuestionTimings,
  computeRemainingSec,
  deriveInstantProgress,
  formatAttemptStatus,
  formatClockCountdown,
  formatDurationSec,
  getLockedQuestionIndices,
} from '../../src/lib/logic/instantProgress';

describe('instantProgress logic', () => {
  it('computes clock offset and remaining seconds accurately', () => {
    const clientNow = Date.parse('2026-12-03T10:00:00.000Z');
    const serverNow = '2026-12-03T10:00:05.000Z'; // server is 5s ahead
    const offset = computeClockOffsetMs(serverNow, clientNow);
    expect(offset).toBe(5000);

    const deadline = '2026-12-03T10:01:05.000Z'; // 60s left on server
    expect(computeRemainingSec(deadline, offset, clientNow)).toBe(60);
    expect(computeRemainingSec(deadline, offset, clientNow + 60_000)).toBe(0);
    expect(computeRemainingSec(deadline, offset, clientNow + 90_000)).toBe(0);
  });

  it('builds locked question set without allowing skips', () => {
    expect([...getLockedQuestionIndices(-1, 3)]).toEqual([]);
    expect([...getLockedQuestionIndices(0, 3)]).toEqual([0]);
    expect([...getLockedQuestionIndices(1, 3)]).toEqual([0, 1]);
    expect([...getLockedQuestionIndices(5, 3)]).toEqual([0, 1, 2]);
    expect([...getLockedQuestionIndices([], 1)]).toEqual([]);
    expect([...getLockedQuestionIndices([0], 2)]).toEqual([0]);
    expect([...getLockedQuestionIndices([0, 2], 3)]).toEqual([0, 2]);
  });

  it('handles array locked_idx and per-question deadlines map from server progress RPC', () => {
    const clientNow = Date.parse('2026-12-03T10:00:00.000Z');
    const snap = deriveInstantProgress(
      {
        current_idx: 0,
        locked_idx: [],
        question_started_at: { '0': '2026-12-03T10:00:00.000Z' },
        question_durations: [600],
        deadlines: { '0': '2026-12-03T10:10:00.000Z' },
      },
      '2026-12-03T10:10:00.000Z',
      1,
      0,
      clientNow,
    );
    expect([...snap.lockedIndices]).toEqual([]);
    expect(snap.questionDeadlineIso).toBe('2026-12-03T10:10:00.000Z');
    expect(snap.questionRemainingSec).toBe(600);
  });

  it('caps question remaining time by total deadline and clamps activeIdx', () => {
    const clientNow = Date.parse('2026-12-03T10:00:00.000Z');
    const snap = deriveInstantProgress(
      {
        current_idx: 1,
        locked_idx: 0,
        question_started_at: '2026-12-03T10:00:00.000Z',
        question_durations_sec: [300, 300, 300],
        question_deadline: '2026-12-03T10:05:00.000Z', // 300s
        question_remaining_seconds: 300,
      },
      '2026-12-03T10:02:00.000Z', // total deadline is only 120s away
      3,
      0,
      clientNow,
    );

    expect(snap.activeIdx).toBe(1);
    expect([...snap.lockedIndices]).toEqual([0]);
    expect(snap.totalRemainingSec).toBe(120);
    expect(snap.questionRemainingSec).toBe(120);
  });

  it('formats countdown cleanly', () => {
    expect(formatClockCountdown(0)).toBe('00:00');
    expect(formatClockCountdown(65)).toBe('01:05');
    expect(formatClockCountdown(3661)).toBe('01:01:01');
    expect(formatDurationSec(125)).toBe('2m 5s');
  });

  it('formats live/time-lapsed/malpractice status and computes per-question timings', () => {
    expect(formatAttemptStatus({ submitted_at: '2026-12-07T10:10:00Z', ended_reason: 'time_expired' }).label).toBe(
      'Time lapsed & submitted',
    );
    expect(formatAttemptStatus({ auto_submitted_breach: true, submitted_at: '2026-12-07T10:05:00Z' }).label).toBe(
      'Auto-submitted (Malpractice)',
    );
    expect(formatAttemptStatus({}).label).toBe('Live');

    const timings = computeQuestionTimings({
      assignedQuestionIds: ['q1', 'q2'],
      startedAt: '2026-12-07T10:00:00.000Z',
      submittedAt: '2026-12-07T10:06:15.000Z',
      questionStartedAt: { '0': '2026-12-07T10:00:00.000Z', '1': '2026-12-07T10:03:00.000Z' },
      lockedIdx: [0, 1],
    });
    expect(timings).toHaveLength(2);
    expect(timings[0]?.durationSec).toBe(180);
    expect(timings[1]?.durationSec).toBe(195);
  });
});
