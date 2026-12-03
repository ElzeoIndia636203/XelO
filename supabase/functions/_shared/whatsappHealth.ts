import { fetchWithTimeout } from './http.ts';

export interface WhatsAppHealthAdminClient {
  rpc: (
    fn: string,
    params?: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: { message?: string } | null }>;
  from: (table: string) => {
    select: (cols: string) => {
      eq: (col: string, val: unknown) => {
        eq: (col2: string, val2: unknown) => Promise<{ data: unknown[] | null; error: unknown }>;
      };
    };
  };
}

function getEnv(key: string): string {
  const d = (globalThis as { Deno?: { env?: { get?: (k: string) => string | undefined } } }).Deno;
  return d?.env?.get?.(key)?.trim() ?? '';
}

async function sendSuperAdminAlert(
  admin: WhatsAppHealthAdminClient,
  opts: {
    kind: 'degraded' | 'recovered';
    provider: string;
    reason: string;
    consecutiveFailures: number;
  },
  fetchImpl: typeof fetchWithTimeout = fetchWithTimeout,
) {
  const { data: admins } = await admin
    .from('profiles')
    .select('id, email, full_name')
    .eq('role', 'super_admin')
    .eq('active', true);

  const list = (admins ?? []) as Array<{ id: string; email: string; full_name?: string }>;
  if (list.length === 0) return;

  const title =
    opts.kind === 'degraded'
      ? `WhatsApp (${opts.provider}) degraded`
      : `WhatsApp (${opts.provider}) recovered`;
  const body =
    opts.kind === 'degraded'
      ? `WhatsApp provider "${opts.provider}" failed ${opts.consecutiveFailures} consecutive times (last reason: ${opts.reason}). Login page has switched to Email OTP fallback.`
      : `WhatsApp provider "${opts.provider}" is healthy again and ready to send OTPs and notifications.`;

  for (const sa of list) {
    await admin
      .rpc('notify', {
        p_user_id: sa.id,
        p_kind: 'whatsapp_health',
        p_title: title,
        p_body: body,
        p_link: '/app/admin',
      })
      .catch(() => {});
  }

  const brevoApiKey = getEnv('BREVO_API_KEY');
  const senderEmail = getEnv('BREVO_SENDER_EMAIL');
  const senderName = getEnv('BREVO_SENDER_NAME') || 'XeIO';
  if (!brevoApiKey || !senderEmail) return;

  try {
    await fetchImpl(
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
          to: list.map((sa) => ({ email: sa.email, name: sa.full_name || sa.email })),
          subject: `[XeIO] ${title}`,
          textContent: `${body}\n\nOpen Super Admin console: ${getEnv('SITE_URL')}/app/admin`,
        }),
      },
      8_000,
    );
  } catch (err) {
    console.error('[whatsapp-health] brevo alert failed', err instanceof Error ? err.message : 'error');
  }
}

export async function recordAndAlertWhatsAppHealth(
  admin: WhatsAppHealthAdminClient | undefined,
  opts: {
    provider: 'openwa' | 'meta' | 'none';
    ok: boolean;
    reason: string;
  },
  fetchImpl: typeof fetchWithTimeout = fetchWithTimeout,
): Promise<void> {
  if (!admin || opts.provider === 'none') return;
  try {
    const { data, error } = await admin.rpc('record_whatsapp_send_result', {
      p_provider: opts.provider,
      p_ok: opts.ok,
      p_reason: opts.reason,
    });
    if (error || !data) return;

    const row = data as {
      previous_status?: string;
      status?: string;
      consecutive_failures?: number;
    };

    if (row.previous_status === 'healthy' && row.status === 'degraded') {
      const { data: allowed } = await admin.rpc('mark_whatsapp_alert_sent', {
        p_provider: opts.provider,
      });
      if (allowed === true) {
        await sendSuperAdminAlert(
          admin,
          {
            kind: 'degraded',
            provider: opts.provider,
            reason: opts.reason,
            consecutiveFailures: row.consecutive_failures ?? 3,
          },
          fetchImpl,
        );
      }
    } else if (row.previous_status === 'degraded' && row.status === 'healthy') {
      await sendSuperAdminAlert(
        admin,
        {
          kind: 'recovered',
          provider: opts.provider,
          reason: 'ok',
          consecutiveFailures: 0,
        },
        fetchImpl,
      );
    }
  } catch (err) {
    console.error('[whatsapp-health] update failed', err instanceof Error ? err.message : 'error');
  }
}
