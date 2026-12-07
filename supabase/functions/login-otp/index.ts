import { z } from 'npm:zod@3.24.2';
import { adminClient } from '../_shared/clients.ts';
import { json, readJsonBody, withHandler } from '../_shared/http.ts';
import {
  buildUniformOtpRequestResponse,
  extractClientIp,
  sha256Hex,
} from '../_shared/loginOtp.ts';
import { checkRateLimit } from '../_shared/rate-limit.ts';
import { verifyTurnstile } from '../_shared/turnstile.ts';
import { sendWhatsAppMessage } from '../_shared/whatsapp.ts';
import type { WhatsAppHealthAdminClient } from '../_shared/whatsappHealth.ts';

const StatusSchema = z.object({
  action: z.literal('status'),
});

const RequestOtpSchema = z.object({
  action: z.literal('request'),
  email: z.string().email().max(254),
  channel: z.enum(['app', 'whatsapp']).default('app'),
  turnstileToken: z.string().max(4096).optional(),
});

const VerifyOtpSchema = z.object({
  action: z.literal('verify'),
  otpId: z.string().uuid(),
  email: z.string().email().max(254),
  code: z.string().min(6).max(6),
});

const PollOtpSchema = z.object({
  action: z.literal('poll'),
  otpId: z.string().uuid(),
  email: z.string().email().max(254),
});

const BodySchema = z.discriminatedUnion('action', [
  StatusSchema,
  RequestOtpSchema,
  VerifyOtpSchema,
  PollOtpSchema,
]);

function generateSixDigitCode(): string {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return String(arr[0]! % 1_000_000).padStart(6, '0');
}

function generateTwoDigitMatchCode(): string {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return String(arr[0]! % 100).padStart(2, '0');
}

Deno.serve(withHandler(async (req: Request, { origin }) => {
  const parsedBody = await readJsonBody<unknown>(req, 64 * 1024);
  if (!parsedBody.ok) return parsedBody.res;

  const parsed = BodySchema.safeParse(parsedBody.data);
  if (!parsed.success) return json({ error: 'invalid_input' }, 400, origin);

  const admin = adminClient();
  const payload = parsed.data;
  const clientIp = extractClientIp(req.headers);

  // Per-IP rate limit across all actions (atomic DB upsert)
  const ipLimit = payload.action === 'poll' || payload.action === 'status' ? 60 : 12;
  const { data: ipAllowed } = await admin.rpc('check_otp_ip_rate_limit', {
    p_ip: clientIp,
    p_limit: ipLimit,
    p_window_seconds: 120,
  });
  if (ipAllowed === false) {
    return json({ error: 'rate_limited' }, 429, origin);
  }

  if (payload.action === 'status') {
    const { data: avail } = await admin.rpc('whatsapp_is_available');
    return json({ whatsappAvailable: avail !== false }, 200, origin);
  }

  const cleanEmail = payload.email.trim().toLowerCase();

  const { data: prof } = await admin
    .from('profiles')
    .select('id, institution_id, email, active, phone')
    .eq('email', cleanEmail)
    .maybeSingle<{
      id: string;
      institution_id: string | null;
      email: string;
      active: boolean;
      phone: string | null;
    }>();

  if (payload.action === 'request') {
    const reqRate = await checkRateLimit(admin, {
      endpoint: 'login-otp-req',
      ip: clientIp,
      windowSeconds: 600,
      max: 300,
      failClosed: true,
    });
    if (!reqRate.allowed) {
      return json({ error: 'rate_limited' }, 429, origin);
    }

    const turnstile = await verifyTurnstile(payload.turnstileToken, clientIp);
    if (!turnstile.ok) {
      return json({ error: 'turnstile_failed' }, 403, origin);
    }

    const expiresAt = new Date(Date.now() + 2 * 60_000).toISOString();
    const matchCode = generateTwoDigitMatchCode();

    // Uniform generic response for unknown, not-onboarded, or deactivated emails
    if (!prof || !prof.active) {
      return json(
        buildUniformOtpRequestResponse({
          otpId: crypto.randomUUID(),
          expiresAt,
          matchCode,
          whatsappSent: false,
          channel: payload.channel,
        }),
        200,
        origin,
      );
    }

    const twoMinAgo = new Date(Date.now() - 2 * 60_000).toISOString();
    // Scope per-user rate limit by (user_id, request_ip) so an attacker spamming
    // from one IP cannot keep a victim locked out from their own IP.
    if (payload.channel === 'whatsapp') {
      const { data: recentWa } = await admin
        .from('in_app_otps')
        .select('created_at')
        .eq('user_id', prof.id)
        .eq('purpose', 'login_verify')
        .eq('request_ip', clientIp)
        .gte('created_at', twoMinAgo)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle<{ created_at: string }>();

      if (recentWa) {
        const elapsedMs = Date.now() - new Date(recentWa.created_at).getTime();
        const retryAfterSeconds = Math.max(1, Math.ceil((2 * 60_000 - elapsedMs) / 1000));
        return json({ error: 'whatsapp_otp_cooldown', retryAfterSeconds }, 429, origin);
      }
    } else {
      const { count } = await admin
        .from('in_app_otps')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', prof.id)
        .eq('purpose', 'login_verify')
        .eq('request_ip', clientIp)
        .gte('created_at', twoMinAgo);

      if ((count ?? 0) >= 3) {
        return json({ error: 'rate_limited' }, 429, origin);
      }
    }

    // Expire only pending OTPs from this same client IP so an attacker cannot
    // continuously invalidate the victim's active prompt from another IP.
    await admin
      .from('in_app_otps')
      .update({ status: 'expired', display_code: '' })
      .eq('user_id', prof.id)
      .eq('purpose', 'login_verify')
      .eq('request_ip', clientIp)
      .eq('status', 'pending');

    const code = generateSixDigitCode();
    const codeHash = await sha256Hex(code);

    const { data: created, error: insErr } = await admin
      .from('in_app_otps')
      .insert({
        institution_id: prof.institution_id,
        user_id: prof.id,
        purpose: 'login_verify',
        context_label: `Sign-in request`,
        display_code: payload.channel === 'app' ? code : '',
        code_hash: codeHash,
        approval_match_code: matchCode,
        request_ip: clientIp,
        expires_at: expiresAt,
      })
      .select('id, expires_at')
      .single<{ id: string; expires_at: string }>();

    if (insErr || !created) {
      return json({ error: 'db_insert_failed' }, 500, origin);
    }

    let whatsappSent = false;
    let whatsappReason: string | null = payload.channel === 'whatsapp' ? 'no_phone' : null;
    if (payload.channel === 'whatsapp' && prof.phone) {
      const otpTemplate = Deno.env.get('WHATSAPP_OTP_TEMPLATE')?.trim() || undefined;
      const waOut = await sendWhatsAppMessage({
        phone: prof.phone,
        text: `XeIO Sign-in OTP: ${code}. Valid for 2 minutes.`,
        templateName: otpTemplate,
        templateParams: otpTemplate ? [code] : undefined,
        admin: admin as unknown as WhatsAppHealthAdminClient,
      });
      whatsappSent = waOut.ok;
      whatsappReason = waOut.reason;
    }

    return json(
      buildUniformOtpRequestResponse({
        otpId: created.id,
        expiresAt: created.expires_at,
        matchCode,
        whatsappSent,
        whatsappReason,
        channel: payload.channel,
      }),
      200,
      origin,
    );
  }

  // Uniform generic failure for unknown / inactive accounts during verify or poll
  if (!prof || !prof.active) {
    return json({ error: 'otp_not_pending' }, 400, origin);
  }

  if (payload.action === 'poll') {
    const { data: pollRes, error: pollErr } = await admin.rpc('login_otp_poll_and_consume', {
      p_otp_id: payload.otpId,
      p_user_id: prof.id,
    });
    if (pollErr || !pollRes) {
      return json({ error: 'otp_not_pending' }, 400, origin);
    }
    const resObj = pollRes as { ok?: boolean; pending?: boolean; status?: string; error?: string; http_status?: number };
    if (resObj.pending) {
      return json({ status: resObj.status ?? 'pending' }, 200, origin);
    }
    if (!resObj.ok) {
      return json({ error: resObj.error ?? 'otp_not_pending' }, resObj.http_status ?? 400, origin);
    }
  } else {
    const { data: verifyRes, error: verifyErr } = await admin.rpc('login_otp_verify_and_consume', {
      p_otp_id: payload.otpId,
      p_user_id: prof.id,
      p_code: payload.code.trim(),
    });
    if (verifyErr || !verifyRes) {
      return json({ error: 'otp_not_pending' }, 400, origin);
    }
    const resObj = verifyRes as { ok?: boolean; error?: string; http_status?: number };
    if (!resObj.ok) {
      return json({ error: resObj.error ?? 'invalid_otp' }, resObj.http_status ?? 400, origin);
    }
  }

  const { data: linkData, error: linkErr } = await admin.auth.admin.generateLink({
    type: 'magiclink',
    email: prof.email,
  });

  if (linkErr || !linkData?.properties?.hashed_token) {
    return json({ error: 'auth_failed' }, 500, origin);
  }

  return json(
    {
      status: 'approved',
      email: prof.email,
      tokenHash: linkData.properties.hashed_token,
    },
    200,
    origin,
  );
}));
