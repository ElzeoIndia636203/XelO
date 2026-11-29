import { z } from 'npm:zod@3.24.2';
import { adminClient } from '../_shared/clients.ts';
import { json, readPostJson } from '../_shared/http.ts';

const RequestOtpSchema = z.object({
  action: z.literal('request'),
  email: z.string().email().max(254),
  channel: z.enum(['app', 'whatsapp']).default('app'),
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

const BodySchema = z.discriminatedUnion('action', [RequestOtpSchema, VerifyOtpSchema, PollOtpSchema]);

function normalizeWhatsappNumber(raw: string): string {
  const digits = raw.replace(/[^0-9]/g, '');
  if (digits.length === 10) return `91${digits}`;
  return digits;
}

async function sendMetaWhatsAppOtp(to: string, code: string): Promise<boolean> {
  const token = Deno.env.get('WHATSAPP_TOKEN')?.trim() ?? '';
  const phoneId = Deno.env.get('WHATSAPP_PHONE_ID')?.trim() ?? '';
  if (!token || !phoneId) return false;
  const tpl = Deno.env.get('WHATSAPP_OTP_TEMPLATE')?.trim();
  const payload = tpl
    ? {
        messaging_product: 'whatsapp',
        to,
        type: 'template',
        template: {
          name: tpl,
          language: { code: 'en' },
          components: [{ type: 'body', parameters: [{ type: 'text', text: code }] }],
        },
      }
    : {
        messaging_product: 'whatsapp',
        to,
        type: 'text',
        text: { body: `XeIO Sign-in OTP: ${code}. Valid for 2 minutes.` },
      };

  const res = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(phoneId)}/messages`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(12_000),
  });
  return res.ok;
}

function generateSixDigitCode(): string {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return String(arr[0]! % 1_000_000).padStart(6, '0');
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get('origin');
  const parsedBody = await readPostJson<unknown>(req);
  if (!parsedBody.ok) return parsedBody.res;

  const parsed = BodySchema.safeParse(parsedBody.data);
  if (!parsed.success) return json({ error: 'invalid_input' }, 400, origin);

  const admin = adminClient();
  const payload = parsed.data;
  const cleanEmail = payload.email.trim().toLowerCase();

  const { data: prof } = await admin
    .from('profiles')
    .select('id, institution_id, email, active, phone')
    .ilike('email', cleanEmail)
    .maybeSingle<{
      id: string;
      institution_id: string | null;
      email: string;
      active: boolean;
      phone: string | null;
    }>();

  if (!prof) {
    return json({ error: 'not_onboarded' }, 404, origin);
  }
  if (!prof.active) {
    return json({ error: 'account_deactivated' }, 403, origin);
  }

  if (payload.action === 'request') {
    const twoMinAgo = new Date(Date.now() - 2 * 60_000).toISOString();
    const { count } = await admin
      .from('in_app_otps')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', prof.id)
      .eq('purpose', 'login_verify')
      .gte('created_at', twoMinAgo);

    if ((count ?? 0) >= 3) {
      return json({ error: 'rate_limited' }, 429, origin);
    }

    await admin
      .from('in_app_otps')
      .update({ status: 'expired' })
      .eq('user_id', prof.id)
      .eq('purpose', 'login_verify')
      .eq('status', 'pending');

    const code = generateSixDigitCode();
    const expiresAt = new Date(Date.now() + 2 * 60_000).toISOString();
    const { data: created, error: insErr } = await admin
      .from('in_app_otps')
      .insert({
        institution_id: prof.institution_id,
        user_id: prof.id,
        purpose: 'login_verify',
        context_label: 'Sign-in from new browser',
        display_code: code,
        expires_at: expiresAt,
      })
      .select('id, expires_at')
      .single<{ id: string; expires_at: string }>();

    if (insErr || !created) {
      return json({ error: 'db_insert_failed' }, 500, origin);
    }

    let whatsappSent = false;
    if (payload.channel === 'whatsapp' && prof.phone) {
      whatsappSent = await sendMetaWhatsAppOtp(normalizeWhatsappNumber(prof.phone), code);
    }

    return json(
      {
        otpId: created.id,
        expiresAt: created.expires_at,
        whatsappSent,
      },
      200,
      origin,
    );
  }

  const { data: otpRow } = await admin
    .from('in_app_otps')
    .select('id, user_id, display_code, status, attempts, expires_at')
    .eq('id', payload.otpId)
    .eq('user_id', prof.id)
    .eq('purpose', 'login_verify')
    .maybeSingle<{
      id: string;
      user_id: string;
      display_code: string;
      status: string;
      attempts: number;
      expires_at: string;
    }>();

  if (!otpRow) {
    return json({ error: 'otp_not_pending' }, 404, origin);
  }

  if (otpRow.status === 'locked') {
    return json({ error: 'otp_locked' }, 403, origin);
  }

  if (new Date(otpRow.expires_at).getTime() <= Date.now()) {
    await admin.from('in_app_otps').update({ status: 'expired' }).eq('id', otpRow.id);
    return json({ error: 'otp_expired' }, 400, origin);
  }

  if (payload.action === 'poll') {
    if (otpRow.status !== 'approved') {
      return json({ status: otpRow.status }, 200, origin);
    }
  } else {
    if (otpRow.status !== 'pending' && otpRow.status !== 'approved') {
      return json({ error: 'otp_not_pending' }, 400, origin);
    }
    if (otpRow.status === 'pending' && payload.code.trim() !== otpRow.display_code) {
      const nextAttempts = otpRow.attempts + 1;
      const locked = nextAttempts >= 5;
      await admin
        .from('in_app_otps')
        .update({
          attempts: nextAttempts,
          status: locked ? 'locked' : 'pending',
        })
        .eq('id', otpRow.id);
      return json({ error: locked ? 'otp_locked' : 'invalid_otp' }, 400, origin);
    }
  }

  // Consume OTP atomically (mark expired so it cannot be reused)
  await admin
    .from('in_app_otps')
    .update({ status: 'expired', verified_at: new Date().toISOString() })
    .eq('id', otpRow.id);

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
});
