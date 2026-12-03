import { describe, expect, it } from 'vitest';
import { as, freshDb } from './harness';

describe('Phase 1 rate_limits table and rate_limit_hit RPC', () => {
  it('allows exactly N hits then blocks, including concurrent calls, and revokes non-service access', async () => {
    const db = await freshDb();

    // Concurrent calls for max = 5 (as service_role / superuser)
    const results = await Promise.all(
      Array.from({ length: 8 }, async () => {
        const r = await db.query<{ allowed: boolean }>(
          `SELECT public.rate_limit_hit('test-endpoint:ip:1.2.3.4', 60, 5) AS allowed`,
        );
        return r.rows[0]?.allowed;
      }),
    );

    expect(results.filter(Boolean)).toHaveLength(5);
    expect(results.filter((x) => x === false)).toHaveLength(3);

    // anon and authenticated cannot call rate_limit_hit or read rate_limits
    await expect(
      as(db, null, () => db.query(`SELECT public.rate_limit_hit('test-anon', 60, 5)`)),
    ).rejects.toThrow(/permission denied/i);

    await expect(
      as(db, '00000000-0000-0000-0000-000000000010', () =>
        db.query(`SELECT * FROM public.rate_limits`),
      ),
    ).rejects.toThrow(/permission denied/i);

    // cleanup_rate_limits deletes stale rows and keeps fresh rows
    await db.exec(`
      INSERT INTO public.rate_limits (key, window_start, count)
      VALUES ('old-key', now() - interval '3 hours', 10);
    `);

    const cleaned = await db.query<{ n: number }>(`SELECT public.cleanup_rate_limits(120) AS n`);
    expect(cleaned.rows[0]?.n).toBe(1);

    const remaining = await db.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM public.rate_limits WHERE key = 'test-endpoint:ip:1.2.3.4'`,
    );
    expect(Number(remaining.rows[0]?.count ?? 0)).toBe(1);
  });
});
