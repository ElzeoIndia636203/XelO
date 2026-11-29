import { z } from 'npm:zod@3.24.2';
import { adminClient, userClient } from '../_shared/clients.ts';
import { json, readPostJson } from '../_shared/http.ts';

const OtpSchema = z.object({
  kind: z.literal('otp'),
  otpId: z.string().uuid(),
});

const AlertSchema = z.object({
  kind: z.literal('critical_notification'),
  userIds: z.array(z.string().uuid()).min(1).max(200),
  title: z.string().min(1).max(120),
  body: z.string().min(1).max(400),
  link: z.string().max(240).optional(),
});

const RequestSchema = z.discriminatedUnion('kind', [OtpSchema, AlertSchema]);

function normalizeWhatsappNumber(raw: string): string {
  const digits = raw.replace(/[^0-9]/g, '');
  if (digits.length === 10) return `91${digits}`;
  return digits;
}

async function sendMetaWhatsAppMessage({
  token,
  phoneId,
  to,
  templateName,
  templateParams,
  fallbackText,
}: {
  token: string;
  phoneId: string;
  to: string;
  templateName?: string;
  templateParams?: string[];
  fallbackText: string;
}): Promise<{ ok: boolean; status: number }> {
  const payload = templateName
    ? {
        messaging_product: 'whatsapp',
        to,
        type: 'template',
        template: {
          name: templateName,
          language: { code: 'en' },
          ...(templateParams && templateParams.length > 0
            ? {
                components: [
                  {
                    type: 'body',
                    parameters: templateParams.map((text) => ({ type: 'text', text })),
                  },
                ],
              }
            : {}),
        },
      }
    : {
        messaging_product: 'whatsapp',
        to,
        type: 'text',
        text: { body: fallbackText },
      };

  const res = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(phoneId)}/messages`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15_000),
  });
  return { ok: res.ok, status: res.status };
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get('origin');
  const parsedBody = await readPostJson<unknown>(req);
  if (!parsedBody.ok) return parsedBody.res;

  const authHeader = req.headers.get('authorization');
  if (!authHeader) return json({ error: 'forbidden' }, 401, origin);

  const parsed = RequestSchema.safeParse(parsedBody.data);
  if (!parsed.success) return json({ error: 'invalid_input' }, 400, origin);

  const uClient = userClient(authHeader);
  const { data: authData, error: authErr } = await uClient.auth.getUser();
  if (authErr || !authData.user) return json({ error: 'forbidden' }, 401, origin);

  const token = Deno.env.get('WHATSAPP_TOKEN')?.trim() ?? '';
  const phoneId = Deno.env.get('WHATSAPP_PHONE_ID')?.trim() ?? '';
  if (!token || !phoneId) {
    return json({ ok: true, skipped: true, reason: 'whatsapp_not_configured' }, 200, origin);
  }

  const admin = adminClient();
  const payload = parsed.data;

  if (payload.kind === 'otp') {
    const { data: otpRow } = await admin
      .from('in_app_otps')
      .select('id, user_id, display_code, context_label, status, expires_at')
      .eq('id', payload.otpId)
      .eq('user_id', authData.user.id)
      .maybeSingle<{
        id: string;
        user_id: string;
        display_code: string;
        context_label: string;
        status: string;
        expires_at: string;
      }>();

    if (!otpRow || otpRow.status !== 'pending' || new Date(otpRow.expires_at).getTime() <= Date.now()) {
      return json({ error: 'otp_not_pending' }, 400, origin);
    }

    const { data: prof } = await admin
      .from('profiles')
      .select('phone, whatsapp_opt_in')
      .eq('id', authData.user.id)
      .maybeSingle<{ phone: string | null; whatsapp_opt_in: boolean }>();

    if (!prof?.phone) {
      return json({ ok: true, skipped: true, reason: 'no_phone_number' }, 200, origin);
    }

    const otpTemplate = Deno.env.get('WHATSAPP_OTP_TEMPLATE')?.trim() || undefined;
    const to = normalizeWhatsappNumber(prof.phone);
    const out = await sendMetaWhatsAppMessage({
      token,
      phoneId,
      to,
      templateName: otpTemplate,
      templateParams: otpTemplate ? [otpRow.display_code] : undefined,
      fallbackText: `XeIO Verification OTP: ${otpRow.display_code}${otpRow.context_label ? ` (${otpRow.context_label})` : ''}. Valid for 2 minutes.`,
    });

    return json({ ok: out.ok, sent: out.ok ? 1 : 0 }, out.ok ? 200 : 502, origin);
  }

  // Critical notification dispatch: staff only
  const { data: caller } = await admin
    .from('profiles')
    .select('role, institution_id')
    .eq('id', authData.user.id)
    .maybeSingle<{ role: string; institution_id: string | null }>();

  if (!caller || !['super_admin', 'vc', 'coe', 'dean', 'hod', 'faculty'].includes(caller.role)) {
    return json({ error: 'forbidden' }, 403, origin);
  }

  let q = admin
    .from('profiles')
    .select('id, phone, whatsapp_opt_in')
    .in('id', payload.userIds)
    .eq('whatsapp_opt_in', true)
    .not('phone', 'is', null);

  if (caller.role !== 'super_admin' && caller.institution_id) {
    q = q.eq('institution_id', caller.institution_id);
  }

  const { data: targets } = await q;
  const list = (targets ?? []) as Array<{ id: string; phone: string | null }>;
  const alertTemplate = Deno.env.get('WHATSAPP_ALERT_TEMPLATE')?.trim() || undefined;
  const msgText = `[XeIO] ${payload.title}\n${payload.body}`;

  let sent = 0;
  for (const t of list) {
    if (!t.phone) continue;
    const out = await sendMetaWhatsAppMessage({
      token,
      phoneId,
      to: normalizeWhatsappNumber(t.phone),
      templateName: alertTemplate,
      templateParams: alertTemplate ? [payload.title, payload.body] : undefined,
      fallbackText: msgText,
    });
    if (out.ok) sent += 1;
  }

  return json({ ok: true, sent, totalEligible: list.length }, 200, origin);
});
