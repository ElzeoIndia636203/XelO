import { memo, useEffect, useRef, useState } from 'react';
import { computeRemainingSec, formatClockCountdown } from '../lib/logic/instantProgress';

export interface QuestionTimerProps {
  questionDeadlineIso: string | null;
  totalDeadlineIso: string | null;
  clockOffsetMs: number;
  locked: boolean;
  paused?: boolean;
  onTimeout: () => void;
}

export const QuestionTimer = memo(function QuestionTimer({
  questionDeadlineIso,
  totalDeadlineIso,
  clockOffsetMs,
  locked,
  paused = false,
  onTimeout,
}: QuestionTimerProps) {
  const onTimeoutRef = useRef(onTimeout);
  onTimeoutRef.current = onTimeout;
  const firedRef = useRef(false);

  const computeLeft = () => {
    const qLeft = questionDeadlineIso ? computeRemainingSec(questionDeadlineIso, clockOffsetMs) : null;
    const tLeft = totalDeadlineIso ? computeRemainingSec(totalDeadlineIso, clockOffsetMs) : null;
    if (qLeft !== null && tLeft !== null) return Math.min(qLeft, tLeft);
    return qLeft ?? tLeft ?? 0;
  };

  const [remainingSec, setRemainingSec] = useState<number>(() => computeLeft());

  useEffect(() => {
    firedRef.current = false;
    setRemainingSec(computeLeft());
    if (locked || paused) return;

    const tick = () => {
      const left = computeLeft();
      setRemainingSec(left);
      if (left <= 0 && !firedRef.current) {
        firedRef.current = true;
        onTimeoutRef.current();
      }
    };

    const initId = window.setTimeout(tick, 0);
    const id = window.setInterval(tick, 1000);
    return () => {
      window.clearTimeout(initId);
      window.clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [questionDeadlineIso, totalDeadlineIso, clockOffsetMs, locked, paused]);

  const label = locked ? 'Submitted' : `Time left: ${formatClockCountdown(remainingSec)}`;
  const urgent = !locked && remainingSec > 0 && remainingSec < 60;

  return (
    <span
      className="mono"
      style={{
        fontSize: 11.5,
        fontWeight: 700,
        padding: '2px 8px',
        borderRadius: 4,
        background: urgent ? '#5B1D12' : '#3A2618',
        color: urgent ? '#FECACA' : '#FFB48A',
      }}
    >
      {label}
    </span>
  );
});
