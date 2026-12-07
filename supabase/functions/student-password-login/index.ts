import { z } from 'npm:zod@3.24.2';
import { adminClient } from '../_shared/clients.ts';
import { json, readJsonBody, withHandler } from '../_shared/http.ts';
import { checkRateLimit, extractClientIpFromHeaders, sha256Hex } from '../_shared/rate-limit.ts';
import { verifyStudentPrnPassword } from '../_shared/studentPassword.ts';
import { verifyTurnstile } from '../_shared/turnstile.ts';

const BodySchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(1).max(128),
  turnstileToken: z.string().max(4096).optional(),
});

Deno.serve(withHandler(async (req: Request, { origin }) => {
  const parsedBody = await readJsonBody<unknown>(req, 32 * 1024);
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
    endpoint: 'student-password-ip',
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
    endpoint: 'student-password-email',
    emailHash,
    windowSeconds: 600,
    max: 15,
    failClosed: true,
  });
  if (!emailRate.allowed) {
    return json({ error: 'rate_limited' }, 429, origin);
  }

  const turnstile = await verifyTurnstile(parsed.data.turnstileToken, clientIp);
  if (!turnstile.ok) {
    return json({ error: 'turnstile_failed' }, 403, origin);
  }

  const { data: preflight } = await admin.rpc('preflight_sign_in', {
    p_email: cleanEmail,
  });
  if (preflight === 'deactivated') {
    return json({ error: 'deactivated' }, 403, origin);
  }
  if (preflight !== 'ok') {
    return json({ error: 'not_onboarded' }, 403, origin);
  }

  const { data: prof } = await admin
    .from('profiles')
    .select('id, institution_id, role, active, roll_no')
    .eq('email', cleanEmail)
    .maybeSingle<{
      id: string;
      institution_id: string | null;
      role: string;
      active: boolean;
      roll_no: string | null;
    }>();

  let expectedPrn: string | null = null;
  let institutionId: string | null = prof?.institution_id ?? null;

  if (prof) {
    if (!prof.active) {
      return json({ error: 'deactivated' }, 403, origin);
    }
    if (prof.role !== 'student') {
      return json({ error: 'student_password_only' }, 403, origin);
    }
    expectedPrn = prof.roll_no;
  }

  if (!expectedPrn || !expectedPrn.trim()) {
    const { data: inv } = await admin
      .from('invites')
      .select('role, roll_no, institution_id')
      .eq('email', cleanEmail)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle<{ role: string; roll_no: string | null; institution_id: string | null }>();

    if (!prof && !inv) {
      return json({ error: 'not_onboarded' }, 403, origin);
    }
    if (inv && inv.role !== 'student') {
      return json({ error: 'student_password_only' }, 403, origin);
    }
    expectedPrn = inv?.roll_no ?? null;
    if (!institutionId) {
      institutionId = inv?.institution_id ?? null;
    }
  }

  if (!expectedPrn || !expectedPrn.trim()) {
    return json({ error: 'prn_not_set' }, 403, origin);
  }

  if (!verifyStudentPrnPassword(parsed.data.password, expectedPrn)) {
    return json({ error: 'invalid_password' }, 401, origin);
  }

  const { data: linkData, error: linkErr } = await admin.auth.admin.generateLink({
    type: 'magiclink',
    email: cleanEmail,
  });

  if (linkErr || !linkData?.properties?.hashed_token) {
    return json({ error: 'internal_error' }, 500, origin);
  }

  if (institutionId) {
    await admin.from('audit_log').insert({
      institution_id: institutionId,
      actor_id: prof?.id ?? null,
      action: 'student_password_login',
      object_type: 'auth',
      object_id: cleanEmail,
      meta: { method: 'prn_password' },
    });
  }

  return json(
    {
      tokenHash: linkData.properties.hashed_token,
      email: cleanEmail,
    },
    200,
    origin,
  );
}));
