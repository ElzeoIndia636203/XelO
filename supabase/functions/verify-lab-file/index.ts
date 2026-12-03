import { z } from 'npm:zod@3.24.2';
import { adminClient } from '../_shared/clients.ts';
import { json, readJsonBody, withHandler } from '../_shared/http.ts';
import { checkRateLimit, sha256Hex } from '../_shared/rate-limit.ts';
import { formatPublicVerifyResponse, type RawVerifyLabFileRow } from '../_shared/verify.ts';

const BodySchema = z.object({
  token: z.string().min(16).max(256),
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
  const rate = await checkRateLimit(admin, {
    endpoint: 'verify-lab-file',
    req,
    windowSeconds: 600,
    max: 30,
    failClosed: true,
  });
  if (!rate.allowed) {
    return json({ error: 'rate_limited' }, 429, origin);
  }

  const tokenHash = await sha256Hex(parsed.data.token.trim());
  const { data: verif, error: verifErr } = await admin
    .from('lab_file_verifications')
    .select('course_id, student_id, expires_at, revoked_at')
    .eq('token_hash', tokenHash)
    .maybeSingle<{
      course_id: string;
      student_id: string;
      expires_at: string;
      revoked_at: string | null;
    }>();

  if (verifErr || !verif) {
    return json({ found: false }, 200, origin);
  }
  if (verif.revoked_at) {
    return json({ found: false, reason: 'revoked' }, 200, origin);
  }
  if (new Date(verif.expires_at).getTime() <= Date.now()) {
    return json({ found: false, reason: 'expired' }, 200, origin);
  }

  const { data: raw, error: rpcErr } = await admin.rpc('verify_lab_file', {
    p_course_id: verif.course_id,
    p_student_id: verif.student_id,
  });

  if (rpcErr) {
    return json({ found: false }, 200, origin);
  }

  return json(formatPublicVerifyResponse(raw as RawVerifyLabFileRow), 200, origin);
}));
