export function extractClientIpFromHeaders(headers: Headers): string {
  const cfIp = headers.get('cf-connecting-ip')?.trim();
  if (cfIp) return cfIp;

  const xff = headers.get('x-forwarded-for');
  if (xff) {
    const first = xff.split(',')[0]?.trim();
    if (first) return first;
  }

  return 'unknown';
}

export async function sha256Hex(value: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function buildRateLimitKey(opts: {
  endpoint: string;
  ip?: string;
  userId?: string;
  emailHash?: string;
  extra?: string;
}): string {
  const parts = [opts.endpoint];
  if (opts.ip) parts.push(`ip:${opts.ip}`);
  if (opts.userId) parts.push(`uid:${opts.userId}`);
  if (opts.emailHash) parts.push(`eh:${opts.emailHash}`);
  if (opts.extra) parts.push(opts.extra);
  return parts.join(':');
}

export interface RateLimitRpcClient {
  rpc: (
    fn: string,
    args: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: { message?: string } | null }>;
}

export async function checkRateLimit(
  admin: RateLimitRpcClient,
  opts: {
    endpoint: string;
    req?: Request;
    ip?: string;
    userId?: string;
    emailHash?: string;
    extra?: string;
    windowSeconds: number;
    max: number;
    failClosed: boolean;
  },
): Promise<{ allowed: boolean; key: string; degraded?: boolean }> {
  const ip = opts.ip ?? (opts.req ? extractClientIpFromHeaders(opts.req.headers) : undefined);
  const key = buildRateLimitKey({
    endpoint: opts.endpoint,
    ip,
    userId: opts.userId,
    emailHash: opts.emailHash,
    extra: opts.extra,
  });

  try {
    const { data, error } = await admin.rpc('rate_limit_hit', {
      p_key: key,
      p_window_seconds: opts.windowSeconds,
      p_max: opts.max,
    });

    if (error || typeof data !== 'boolean') {
      console.warn('[rate-limit-error]', opts.endpoint, error?.message ?? 'invalid_response');
      return { allowed: !opts.failClosed, key, degraded: true };
    }

    return { allowed: data, key };
  } catch (err) {
    console.warn('[rate-limit-exception]', opts.endpoint, err instanceof Error ? err.message : String(err));
    return { allowed: !opts.failClosed, key, degraded: true };
  }
}
