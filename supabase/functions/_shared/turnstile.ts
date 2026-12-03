import { fetchWithTimeout } from './http.ts';

function readEnv(name: string): string {
  const g = globalThis as unknown as {
    Deno?: { env?: { get(k: string): string | undefined } };
    process?: { env?: Record<string, string | undefined> };
  };
  const fromDeno = g.Deno?.env?.get(name);
  if (fromDeno !== undefined) return fromDeno;
  const procEnv = g.process?.env;
  if (!procEnv) return '';
  return new Map(Object.entries(procEnv)).get(name) ?? '';
}

export async function verifyTurnstile(
  token: string | undefined | null,
  clientIp: string,
  fetchFn: (url: string | URL, init?: RequestInit) => Promise<Response> = (url, init) =>
    fetchWithTimeout(url, init, 10_000),
): Promise<{ ok: boolean; skipped?: boolean; reason?: string }> {
  const secret = readEnv('TURNSTILE_SECRET_KEY').trim();
  const env = readEnv('ENVIRONMENT').trim().toLowerCase();
  const isProd = env === 'production';

  if (!secret) {
    if (isProd) {
      return { ok: false, reason: 'turnstile_not_configured' };
    }
    return { ok: true, skipped: true };
  }

  const trimmed = (token ?? '').trim();
  if (!trimmed) {
    return { ok: false, reason: 'turnstile_required' };
  }

  try {
    const body = new URLSearchParams({
      secret,
      response: trimmed,
      remoteip: clientIp,
    });
    const res = await fetchFn('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!res.ok) {
      return { ok: false, reason: 'turnstile_http_error' };
    }
    const data = (await res.json()) as { success?: boolean };
    return data.success ? { ok: true } : { ok: false, reason: 'turnstile_rejected' };
  } catch {
    return { ok: false, reason: 'turnstile_network_error' };
  }
}
