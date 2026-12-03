import { describe, expect, it, vi } from 'vitest';
import { isSafeHttpUrl } from '../../src/lib/logic/domain';
import {
  buildSubmissionPayload,
  runCasesWithConcurrency,
  runOnJudge0,
  type Judge0CircuitState,
} from '../../supabase/functions/_shared/judge0';

describe('Phase 5 abuse & crash resilience', () => {
  it('sets wall_time_limit, stack_limit, and max_processes_and_or_threads on Judge0 payloads', () => {
    const payload = buildSubmissionPayload({ lang: 'python', code: 'print(1)', stdin: '' });
    expect(payload.wall_time_limit).toBe(5);
    expect(payload.max_processes_and_or_threads).toBe(64);
    expect(payload.stack_limit).toBe(65536);
  });

  it('retries 429/500/timeouts up to 2 times and succeeds when retry recovers', async () => {
    const circuit: Judge0CircuitState = { failures: [], openUntil: 0 };
    let calls = 0;
    const fetchFn = vi.fn(async () => {
      calls += 1;
      if (calls === 1) return new Response('rate', { status: 429 });
      if (calls === 2) return new Response('err', { status: 500 });
      return new Response(
        JSON.stringify({
          stdout: btoa('42\n'),
          status: { id: 3, description: 'Accepted' },
          time: '0.01',
          memory: 1024,
        }),
        { status: 200 },
      );
    });

    const out = await runOnJudge0(
      { baseUrl: 'https://judge.local', fetchFn: fetchFn as unknown as typeof fetch, circuit, retryBaseMs: 1 },
      'python',
      'print(42)',
      { ord: 1, input: '', expected: '42' },
    );

    expect(calls).toBe(3);
    expect(out.passed).toBe(true);
  });

  it('opens circuit breaker after 5 consecutive failures and throws judge_unavailable immediately', async () => {
    const circuit: Judge0CircuitState = { failures: [], openUntil: 0 };
    const fetchFn = vi.fn(async () => new Response('down', { status: 503 }));

    for (let i = 0; i < 5; i += 1) {
      await expect(
        runOnJudge0(
          {
            baseUrl: 'https://judge.local',
            fetchFn: fetchFn as unknown as typeof fetch,
            circuit,
            maxRetries: 0,
            retryBaseMs: 1,
          },
          'python',
          'print(1)',
          { ord: 1, input: '', expected: '1' },
        ),
      ).rejects.toThrow(/judge_http_503/);
    }

    const callsBeforeOpen = fetchFn.mock.calls.length;
    await expect(
      runOnJudge0(
        {
          baseUrl: 'https://judge.local',
          fetchFn: fetchFn as unknown as typeof fetch,
          circuit,
          maxRetries: 0,
          retryBaseMs: 1,
        },
        'python',
        'print(1)',
        { ord: 1, input: '', expected: '1' },
      ),
    ).rejects.toThrow(/judge_unavailable/);
    expect(fetchFn.mock.calls.length).toBe(callsBeforeOpen);
  });

  it('caps Judge0 test case concurrency at 3', async () => {
    const circuit: Judge0CircuitState = { failures: [], openUntil: 0 };
    let active = 0;
    let maxActive = 0;

    const fetchFn = vi.fn(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 10));
      active -= 1;
      return new Response(
        JSON.stringify({ stdout: btoa('ok'), status: { id: 3 } }),
        { status: 200 },
      );
    });

    const cases = Array.from({ length: 7 }, (_, i) => ({
      ord: i + 1,
      input: '',
      expected: 'ok',
    }));

    const out = await runCasesWithConcurrency(
      { baseUrl: 'https://judge.local', fetchFn: fetchFn as unknown as typeof fetch, circuit },
      'python',
      'print("ok")',
      cases,
      3,
    );

    expect(out).toHaveLength(7);
    expect(maxActive).toBeLessThanOrEqual(3);
  });

  it('validates safe http/https URLs and rejects javascript/data protocols', () => {
    expect(isSafeHttpUrl('https://docs.python.org/3/')).toBe(true);
    expect(isSafeHttpUrl('http://example.com')).toBe(true);
    expect(isSafeHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeHttpUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isSafeHttpUrl('')).toBe(false);
  });
});
