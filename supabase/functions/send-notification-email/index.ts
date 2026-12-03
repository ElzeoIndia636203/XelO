import { z } from 'npm:zod@3.24.2';
import { adminClient } from '../_shared/clients.ts';
import { fetchWithTimeout, json, readJsonBody, withHandler } from '../_shared/http.ts';
import { checkRateLimit } from '../_shared/rate-limit.ts';
import { timingSafeEqual } from '../_shared/security.ts';

const WebhookSchema = z.object({
  type: z.enum(['INSERT', 'UPDATE', 'DELETE']).optional(),
  table: z.string().optional(),
  schema: z.string().optional(),
  record: z.object({
    id: z.string().uuid(),
    user_id: z.string().uuid().optional(),
    kind: z.string().optional(),
    title: z.string().optional(),
    body: z.string().optional(),
    link: z.string().optional(),
  }),
});

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildAppLink(siteUrl: string, link: string | null | undefined): string {
  const base = siteUrl.replace(/\/+$/, '');
  const trimmed = (link ?? '').trim();
  if (!trimmed || !trimmed.startsWith('/')) {
    return `${base}/app`;
  }
  if (trimmed === '/app' || trimmed.startsWith('/app/')) {
    return `${base}${trimmed}`;
  }
  return `${base}/app${trimmed}`;
}

Deno.serve(withHandler(async (req: Request, { origin }) => {
  const parsedBody = await readJsonBody<unknown>(req, 64 * 1024);
  if (!parsedBody.ok) {
    return parsedBody.res;
  }

  // Authorize caller: must present either matching NOTIFICATION_WEBHOOK_SECRET or service_role bearer token.
  const webhookSecret = Deno.env.get('NOTIFICATION_WEBHOOK_SECRET')?.trim() ?? '';
  if (!webhookSecret) {
    console.error('send-notification-email misconfigured: missing NOTIFICATION_WEBHOOK_SECRET');
    return json({ error: 'server_misconfigured' }, 500, origin);
  }
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim() ?? '';
  const providedSecret = req.headers.get('x-webhook-secret')?.trim() ?? '';
  const authHeader = req.headers.get('authorization')?.trim() ?? '';
  const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';

  const secretOk = Boolean(webhookSecret) && timingSafeEqual(providedSecret, webhookSecret);
  const serviceOk = Boolean(serviceKey) && timingSafeEqual(bearerToken, serviceKey);
  if (!secretOk && !serviceOk) {
    return json({ error: 'forbidden' }, 401, origin);
  }

  const parsed = WebhookSchema.safeParse(parsedBody.data);
  if (!parsed.success) {
    return json({ error: 'invalid_input' }, 400, origin);
  }

  const brevoApiKey = Deno.env.get('BREVO_API_KEY')?.trim() ?? '';
  if (!brevoApiKey) {
    return json({ ok: true, skipped: true, reason: 'brevo_not_configured' }, 200, origin);
  }

  const admin = adminClient();
  const rate = await checkRateLimit(admin, {
    endpoint: 'send-notification-email',
    req,
    windowSeconds: 60,
    max: 120,
    failClosed: false,
  });
  if (!rate.allowed) {
    return json({ error: 'rate_limited' }, 429, origin);
  }
  const { data: notif, error: notifErr } = await admin
    .from('notifications')
    .select('id, user_id, kind, title, body, link')
    .eq('id', parsed.data.record.id)
    .maybeSingle<{
      id: string;
      user_id: string;
      kind: string;
      title: string;
      body: string;
      link: string;
    }>();

  if (notifErr || !notif) {
    return json({ ok: true, skipped: true, reason: 'notification_not_found' }, 200, origin);
  }

  const { data: profile } = await admin
    .from('profiles')
    .select('email, full_name, active')
    .eq('id', notif.user_id)
    .maybeSingle<{ email: string; full_name: string; active: boolean }>();

  if (!profile || !profile.active || !profile.email) {
    return json({ ok: true, skipped: true, reason: 'recipient_unavailable' }, 200, origin);
  }

  const siteUrl = Deno.env.get('SITE_URL')?.trim() ?? '';
  const senderEmail = Deno.env.get('BREVO_SENDER_EMAIL')?.trim() ?? '';
  if (!siteUrl || !senderEmail) {
    console.error('send-notification-email misconfigured: missing SITE_URL or BREVO_SENDER_EMAIL');
    return json({ error: 'server_misconfigured' }, 500, origin);
  }
  const senderName = Deno.env.get('BREVO_SENDER_NAME')?.trim() || 'XeIO';
  const actionUrl = buildAppLink(siteUrl, notif.link);

  const safeName = escapeHtml(profile.full_name || 'Student');
  const safeTitle = escapeHtml(notif.title);
  const safeBody = escapeHtml(notif.body || '');
  const safeUrl = escapeHtml(actionUrl);

  const htmlContent = `
<!DOCTYPE html>
<html lang="en">
<body style="margin:0;padding:0;background:#f7f5f0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#141311;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#ffffff;border:1px solid #e3ded4;border-radius:10px;overflow:hidden;">
          <tr>
            <td style="padding:18px 24px;background:#141311;color:#ffffff;font-size:16px;font-weight:700;letter-spacing:0.2px;">
              XeIO
            </td>
          </tr>
          <tr>
            <td style="padding:24px;">
              <p style="margin:0 0 8px 0;font-size:13px;color:#6b665c;">Hi ${safeName},</p>
              <h2 style="margin:0 0 12px 0;font-size:18px;line-height:1.35;color:#141311;">${safeTitle}</h2>
              ${safeBody ? `<p style="margin:0 0 20px 0;font-size:14px;line-height:1.55;color:#3d3a34;">${safeBody}</p>` : ''}
              <a href="${safeUrl}" style="display:inline-block;padding:10px 18px;background:#0f5c4d;color:#ffffff;text-decoration:none;border-radius:6px;font-size:14px;font-weight:600;">
                Open in XeIO
              </a>
            </td>
          </tr>
          <tr>
            <td style="padding:14px 24px;background:#faf8f4;border-top:1px solid #ece7de;font-size:12px;color:#7a7469;">
              You received this notification from your XeIO Lab Workspace.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`.trim();

  const brevoRes = await fetchWithTimeout(
    'https://api.brevo.com/v3/smtp/email',
    {
      method: 'POST',
      headers: {
        'api-key': brevoApiKey,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        sender: { name: senderName, email: senderEmail },
        to: [{ email: profile.email, name: profile.full_name || profile.email }],
        subject: notif.title,
        htmlContent,
        textContent: `${notif.title}\n\n${notif.body}\n\nOpen in XeIO: ${actionUrl}`,
      }),
    },
    10_000,
  );

  if (!brevoRes.ok) {
    const errText = await brevoRes.text().catch(() => '');
    console.error('[send-notification-email] brevo error', brevoRes.status, errText.slice(0, 200));
    return json({ ok: false, error: 'email_send_failed' }, 502, origin);
  }

  return json({ ok: true, sent: 1 }, 200, origin);
}));
