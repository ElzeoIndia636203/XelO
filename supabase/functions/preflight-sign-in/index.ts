import { z } from 'npm:zod@3.24.2';
import { adminClient } from '../_shared/clients.ts';
import { json, readJsonBody, withHandler } from '../_shared/http.ts';
import { checkRateLimit, extractClientIpFromHeaders, sha256Hex } from '../_shared/rate-limit.ts';
import { verifyTurnstile } from '../_shared/turnstile.ts';
import { formatPreflightResponse } from '../_shared/verify.ts';

const BodySchema = z.object({
  email: z.string().email().max(254),
  turnstileToken: z.string().max(4096).optional(),
});

Deno.serve(withHandler(async (req: Request, { origin }) => {
  const parsedBody = await readJsonBody<unknown>(req, 64 * 1024);
  if (!parsedBody.ok) {
    return parsedBody.res;
  }

  const parsed = BodySchema.safeParse(parsedBody.data);
  if (!parsed.success) {
    return json({ error: 'invalid_input' }, 400, origin);
  }

  const admin = adminClient();
  const cleanEmail = parsed.data.email.trim().toLowerCase();
  const clientIp = extractClientIpFromHeaders(req.headers);

  const ipRate = await checkRateLimit(admin, {
    endpoint: 'preflight-sign-in-ip',
    ip: clientIp,
    windowSeconds: 600,
    max: 500,
    failClosed: true,
  });
  if (!ipRate.allowed) {
    return json({ error: 'rate_limited' }, 429, origin);
  }

  const emailHash = await sha256Hex(cleanEmail);
  const emailRate = await checkRateLimit(admin, {
    endpoint: 'preflight-sign-in-email',
    emailHash,
    windowSeconds: 600,
    max: 20,
    failClosed: true,
  });
  if (!emailRate.allowed) {
    return json({ error: 'rate_limited' }, 429, origin);
  }

  const turnstile = await verifyTurnstile(parsed.data.turnstileToken, clientIp);
  if (!turnstile.ok) {
    return json({ error: 'turnstile_failed' }, 403, origin);
  }

  const { data: rpcRes } = await admin.rpc('preflight_sign_in', {
    p_email: cleanEmail,
  });

  return json(formatPreflightResponse(rpcRes as string | null | undefined), 200, origin);
}));
