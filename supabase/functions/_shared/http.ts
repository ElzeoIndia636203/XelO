const DEFAULT_MAX_BODY_BYTES = 64 * 1024;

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

export function corsHeaders(origin: string | null, methods = 'POST, OPTIONS'): Record<string, string> {
  const allowed = readEnv('ALLOWED_ORIGINS')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': methods,
    Vary: 'Origin',
  };

  if (origin && allowed.includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }

  return headers;
}

export function json(body: unknown, status = 200, origin: string | null = null): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders(origin),
    },
  });
}

export async function readJsonBody<T>(
  req: Request,
  maxBytes = DEFAULT_MAX_BODY_BYTES,
): Promise<{ ok: true; data: T } | { ok: false; res: Response }> {
  const origin = req.headers.get('origin');
  if (req.method === 'OPTIONS') {
    return { ok: false, res: new Response(null, { status: 204, headers: corsHeaders(origin) }) };
  }
  if (req.method !== 'POST') {
    return { ok: false, res: json({ error: 'method_not_allowed' }, 405, origin) };
  }

  const contentLengthHeader = req.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { ok: false, res: json({ error: 'payload_too_large' }, 413, origin) };
    }
  }

  let raw = '';
  if (req.body) {
    const reader = req.body.getReader();
    const decoder = new TextDecoder();
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => {});
            return { ok: false, res: json({ error: 'payload_too_large' }, 413, origin) };
          }
          raw += decoder.decode(value, { stream: true });
        }
      }
      raw += decoder.decode();
    } catch {
      return { ok: false, res: json({ error: 'invalid_json' }, 400, origin) };
    }
  } else {
    raw = await req.text();
    if (new TextEncoder().encode(raw).length > maxBytes) {
      return { ok: false, res: json({ error: 'payload_too_large' }, 413, origin) };
    }
  }

  try {
    return { ok: true, data: JSON.parse(raw) as T };
  } catch {
    return { ok: false, res: json({ error: 'invalid_json' }, 400, origin) };
  }
}

export async function readPostJson<T>(
  req: Request,
  maxBytes = DEFAULT_MAX_BODY_BYTES,
): Promise<{ ok: true; data: T } | { ok: false; res: Response }> {
  return readJsonBody<T>(req, maxBytes);
}

export interface HandlerContext {
  origin: string | null;
  requestId: string;
}

export function withHandler(
  handler: (req: Request, ctx: HandlerContext) => Promise<Response> | Response,
  opts?: { methods?: string },
): (req: Request) => Promise<Response> {
  return async (req: Request): Promise<Response> => {
    const origin = req.headers.get('origin');
    const requestId = crypto.randomUUID();

    if (req.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: corsHeaders(origin, opts?.methods ?? 'POST, OPTIONS'),
      });
    }

    try {
      return await handler(req, { origin, requestId });
    } catch (err) {
      console.error('[edge-error]', requestId, err);
      return json({ error: 'internal_error', request_id: requestId }, 500, origin);
    }
  };
}

export async function fetchWithTimeout(
  url: string | URL,
  init: RequestInit = {},
  ms = 10_000,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}
