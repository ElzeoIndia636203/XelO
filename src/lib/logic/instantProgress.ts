export interface ServerInstantProgress {
  current_idx: number;
  locked_idx: number | number[];
  question_started_at: string | Record<string, string> | null;
  question_durations_sec?: number[];
  question_durations?: number[];
  question_deadline?: string | null;
  deadlines?: Record<string, string>;
  question_remaining_seconds?: number;
  remaining_sec_current?: number;
  remaining_sec_total?: number;
}

export interface InstantProgressSnapshot {
  activeIdx: number;
  lockedIndices: Set<number>;
  questionDeadlineIso: string | null;
  totalDeadlineIso: string | null;
  questionRemainingSec: number;
  totalRemainingSec: number;
}

/**
 * Returns serverNow - clientNow in milliseconds so local countdowns stay aligned with the server clock.
 */
export function computeClockOffsetMs(
  serverNowIso: string | null | undefined,
  clientNowMs: number = Date.now(),
): number {
  if (!serverNowIso) return 0;
  const parsed = Date.parse(serverNowIso);
  if (!Number.isFinite(parsed)) return 0;
  return parsed - clientNowMs;
}

export function getServerNowMs(offsetMs: number, clientNowMs: number = Date.now()): number {
  return clientNowMs + offsetMs;
}

export function computeRemainingSec(
  deadlineIso: string | null | undefined,
  offsetMs: number,
  clientNowMs: number = Date.now(),
): number {
  if (!deadlineIso) return 0;
  const deadlineMs = Date.parse(deadlineIso);
  if (!Number.isFinite(deadlineMs)) return 0;
  const diffMs = deadlineMs - getServerNowMs(offsetMs, clientNowMs);
  return Math.max(0, Math.ceil(diffMs / 1000));
}

export function getLockedQuestionIndices(lockedIdx: number | number[], questionCount: number): Set<number> {
  const locked = new Set<number>();
  if (questionCount <= 0) return locked;
  if (Array.isArray(lockedIdx)) {
    for (const raw of lockedIdx) {
      const idx = Number(raw);
      if (Number.isInteger(idx) && idx >= 0 && idx < questionCount) {
        locked.add(idx);
      }
    }
    return locked;
  }
  if (typeof lockedIdx !== 'number' || !Number.isFinite(lockedIdx) || lockedIdx < 0) return locked;
  const upper = Math.min(lockedIdx, questionCount - 1);
  for (let i = 0; i <= upper; i += 1) {
    locked.add(i);
  }
  return locked;
}

export function formatClockCountdown(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function deriveInstantProgress(
  progress: ServerInstantProgress | null | undefined,
  totalDeadlineIso: string | null | undefined,
  questionCount: number,
  offsetMs: number,
  clientNowMs: number = Date.now(),
): InstantProgressSnapshot {
  const safeCount = Math.max(0, questionCount);
  const rawIdx = progress?.current_idx ?? 0;
  const activeIdx = safeCount > 0 ? Math.min(Math.max(0, rawIdx), safeCount - 1) : 0;
  const lockedIdx = progress?.locked_idx ?? [];
  const lockedIndices = getLockedQuestionIndices(lockedIdx, safeCount);
  const questionDeadlineIso =
    progress?.question_deadline ?? progress?.deadlines?.[String(activeIdx)] ?? null;
  const totalRemainingSec = computeRemainingSec(totalDeadlineIso, offsetMs, clientNowMs);
  const questionRemainingSec = questionDeadlineIso
    ? Math.min(
        computeRemainingSec(questionDeadlineIso, offsetMs, clientNowMs),
        totalDeadlineIso ? totalRemainingSec : Number.MAX_SAFE_INTEGER,
      )
    : totalRemainingSec;

  return {
    activeIdx,
    lockedIndices,
    questionDeadlineIso,
    totalDeadlineIso: totalDeadlineIso ?? null,
    questionRemainingSec: Math.max(0, questionRemainingSec),
    totalRemainingSec: Math.max(0, totalRemainingSec),
  };
}
