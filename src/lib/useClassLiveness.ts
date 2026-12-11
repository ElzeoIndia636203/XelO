import { useEffect, useRef } from 'react';
import { rpc, supabase } from './supabase';

export type LivenessSource = 'portal' | 'engagement' | 'lab';

/**
 * Tracks real-time student portal liveness for an active class session or live engagement.
 * Sends periodic heartbeats (every 15 seconds while tab is visible) to record active seconds
 * on the server (`record_class_liveness`), which auto-computes >80% attendance.
 */
export function useClassLiveness({
  sessionId,
  courseId,
  batchId,
  source = 'portal',
  enabled = true,
  heartbeatIntervalMs = 15000,
}: {
  sessionId?: string | null;
  courseId?: string | null;
  batchId?: string | null;
  source?: LivenessSource;
  enabled?: boolean;
  heartbeatIntervalMs?: number;
}) {
  const resolvedSessionIdRef = useRef<string | null>(sessionId ?? null);
  const resolvedBatchIdRef = useRef<string | null>(batchId ?? null);
  const pendingSecondsRef = useRef<number>(0);
  const lastTickRef = useRef<number>(0);

  useEffect(() => {
    resolvedSessionIdRef.current = sessionId ?? null;
  }, [sessionId]);

  useEffect(() => {
    resolvedBatchIdRef.current = batchId ?? null;
  }, [batchId]);

  useEffect(() => {
    if (!enabled) return;
    let active = true;

    async function ensureSessionResolved() {
      if (resolvedSessionIdRef.current || !courseId) return;
      const { data: sessions } = await supabase
        .from('sessions')
        .select('id, status, scheduled_date, n')
        .eq('course_id', courseId)
        .in('status', ['active', 'conducted'])
        .order('n', { ascending: false })
        .limit(5);
      if (!active || !sessions || sessions.length === 0) return;
      const todayStr = new Date().toISOString().slice(0, 10);
      const preferred =
        sessions.find((s) => s.status === 'active') ??
        sessions.find((s) => s.scheduled_date === todayStr) ??
        sessions[0];
      if (preferred) {
        resolvedSessionIdRef.current = preferred.id;
      }
    }

    async function flushHeartbeat(deltaSecs: number) {
      if (deltaSecs <= 0) return;
      if (!resolvedSessionIdRef.current) {
        await ensureSessionResolved();
      }
      const targetSid = resolvedSessionIdRef.current;
      if (!targetSid || !active) return;

      const chunk = Math.min(60, Math.max(1, Math.round(deltaSecs)));
      try {
        await rpc('record_class_liveness', {
          p_session_id: targetSid,
          p_batch_id: resolvedBatchIdRef.current ?? null,
          p_delta_seconds: chunk,
          p_source: source,
        });
      } catch {
        // Resilient when migration 0139 is not yet pushed on remote DB
      }
    }

    lastTickRef.current = Date.now();
    pendingSecondsRef.current = 0;

    // Immediate initial entry ping (+5s minimum entry pulse once resolved)
    void ensureSessionResolved().then(() => {
      if (active && resolvedSessionIdRef.current) {
        void flushHeartbeat(5);
      }
    });

    const tick = () => {
      const now = Date.now();
      const visible =
        typeof document === 'undefined' || document.visibilityState === 'visible';
      if (visible) {
        const diffSec = Math.round((now - lastTickRef.current) / 1000);
        if (diffSec > 0) {
          pendingSecondsRef.current += Math.min(60, diffSec);
        }
      }
      lastTickRef.current = now;

      if (pendingSecondsRef.current > 0) {
        const toSend = pendingSecondsRef.current;
        pendingSecondsRef.current = 0;
        void flushHeartbeat(toSend);
      }
    };

    const intervalId = window.setInterval(tick, heartbeatIntervalMs);

    const onVisibilityChange = () => {
      const now = Date.now();
      if (document.visibilityState === 'hidden') {
        const diffSec = Math.round((now - lastTickRef.current) / 1000);
        if (diffSec > 0) {
          pendingSecondsRef.current += Math.min(60, diffSec);
        }
        if (pendingSecondsRef.current > 0) {
          const toSend = pendingSecondsRef.current;
          pendingSecondsRef.current = 0;
          void flushHeartbeat(toSend);
        }
      }
      lastTickRef.current = now;
    };

    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      active = false;
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (pendingSecondsRef.current > 0 && resolvedSessionIdRef.current) {
        void flushHeartbeat(pendingSecondsRef.current);
      }
    };
  }, [courseId, enabled, heartbeatIntervalMs, source]);
}
