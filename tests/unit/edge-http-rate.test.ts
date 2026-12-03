import { afterEach, describe, expect, it, vi } from 'vitest';
import { corsHeaders, readJsonBody, withHandler } from '../../supabase/functions/_shared/http';
import { checkRateLimit, extractClientIpFromHeaders } from '../../supabase/functions/_shared/rate-limit';

describe('Phase 1 edge http & rate-limit helpers', () => {
  const prevAllowed = process.env.ALLOWED_ORIGINS;

  afterEach(() => {
    if (prevAllowed === undefined) {
      delete process.env.ALLOWED_ORIGINS;
    } else {
      process.env.ALLOWED_ORIGINS = prevAllowed;
    }
    vi.restoreAllMocks();
  });

  it('does not echo a default origin for disallowed origins', () => {
    process.env.ALLOWED_ORIGINS = 'https://xeio.pages.dev,https://app.xeio.in';
    const okHeaders = corsHeaders('https://xeio.pages.dev');
    expect(okHeaders['Access-Control-Allow-Origin']).toBe('https://xeio.pages.dev');

    const badHeaders = corsHeaders('https://evil.example');
    expect(badHeaders['Access-Control-Allow-Origin']).toBeUndefined();

    const noOrigin = corsHeaders(null);
    expect(noOrigin['Access-Control-Allow-Origin']).toBeUndefined();
  });

  it('readJsonBody returns 413 on oversized Content-Length or streamed body and 400 on invalid JSON', async () => {
    const tooBigHeaderReq = new Request('https://edge.local/test', {
      method: 'POST',
      headers: { 'content-length': '200', 'content-type': 'application/json' },
      body: JSON.stringify({ a: 1 }),
    });
    const r1 = await readJsonBody(tooBigHeaderReq, 64);
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.res.status).toBe(413);

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"k":"' + 'x'.repeat(80) + '"}'));
        controller.close();
      },
    });
    const streamedReq = new Request('https://edge.local/test', {
      method: 'POST',
      body: stream,
      duplex: 'half',
    } as RequestInit);
    const r2 = await readJsonBody(streamedReq, 64);
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.res.status).toBe(413);

    const badJsonReq = new Request('https://edge.local/test', {
      method: 'POST',
      body: '{bad',
    });
    const r3 = await readJsonBody(badJsonReq, 64);
    expect(r3.ok).toBe(false);
    if (!r3.ok) expect(r3.res.status).toBe(400);
  });

  it('withHandler returns 500 JSON with CORS and request_id without leaking internal error text', async () => {
    process.env.ALLOWED_ORIGINS = 'https://xeio.pages.dev';
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const wrapped = withHandler(async () => {
      throw new Error('secret database password leaked');
    });

    const res = await wrapped(
      new Request('https://edge.local/test', {
        method: 'POST',
        headers: { origin: 'https://xeio.pages.dev' },
      }),
    );

    expect(res.status).toBe(500);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://xeio.pages.dev');
    const body = (await res.json()) as { error: string; request_id: string };
    expect(body.error).toBe('internal_error');
    expect(typeof body.request_id).toBe('string');
    expect(JSON.stringify(body)).not.toContain('secret database password leaked');
    expect(spy).toHaveBeenCalled();
  });

  it('checkRateLimit extracts IP and fails closed vs open appropriately', async () => {
    const req = new Request('https://edge.local/test', {
      headers: { 'x-forwarded-for': '203.0.113.5, 10.0.0.1' },
    });
    expect(extractClientIpFromHeaders(req.headers)).toBe('203.0.113.5');

    const failingAdmin = {
      rpc: async () => ({ data: null, error: { message: 'db down' } }),
    };
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const unauth = await checkRateLimit(failingAdmin, {
      endpoint: 'login-otp',
      req,
      windowSeconds: 60,
      max: 10,
      failClosed: true,
    });
    expect(unauth.allowed).toBe(false);
    expect(unauth.key).toBe('login-otp:ip:203.0.113.5');

    const auth = await checkRateLimit(failingAdmin, {
      endpoint: 'run-code',
      req,
      userId: 'u1',
      windowSeconds: 60,
      max: 20,
      failClosed: false,
    });
    expect(auth.allowed).toBe(true);
    expect(auth.degraded).toBe(true);
    expect(warnSpy).toHaveBeenCalled();
  });
});
