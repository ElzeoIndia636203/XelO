export function normalizeWhatsappDigits(raw: string): string {
  const digits = raw.replace(/[^0-9]/g, '');
  if (digits.length === 10) return `91${digits}`;
  return digits;
}

export function isWhatsAppConfigured(): boolean {
  const hasOpenWa = Boolean(
    Deno.env.get('OPENWA_URL')?.trim() &&
      Deno.env.get('OPENWA_API_KEY')?.trim() &&
      Deno.env.get('OPENWA_SESSION')?.trim(),
  );
  const hasMeta = Boolean(
    Deno.env.get('WHATSAPP_TOKEN')?.trim() && Deno.env.get('WHATSAPP_PHONE_ID')?.trim(),
  );
  return hasOpenWa || hasMeta;
}

export async function sendWhatsAppMessage({
  phone,
  text,
  templateName,
  templateParams,
}: {
  phone: string;
  text: string;
  templateName?: string;
  templateParams?: string[];
}): Promise<{ ok: boolean; status: number; provider: 'openwa' | 'meta' | 'none' }> {
  const digits = normalizeWhatsappDigits(phone);
  if (!digits) {
    return { ok: false, status: 400, provider: 'none' };
  }

  const openWaUrl = Deno.env.get('OPENWA_URL')?.trim().replace(/\/+$/, '');
  const openWaKey = Deno.env.get('OPENWA_API_KEY')?.trim();
  const openWaSession = Deno.env.get('OPENWA_SESSION')?.trim();

  if (openWaUrl && openWaKey && openWaSession) {
    try {
      const res = await fetch(
        `${openWaUrl}/api/sessions/${encodeURIComponent(openWaSession)}/messages/send-text`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': openWaKey,
          },
          body: JSON.stringify({
            chatId: `${digits}@c.us`,
            text,
          }),
          signal: AbortSignal.timeout(12_000),
        },
      );
      return { ok: res.ok, status: res.status, provider: 'openwa' };
    } catch {
      return { ok: false, status: 504, provider: 'openwa' };
    }
  }

  const metaToken = Deno.env.get('WHATSAPP_TOKEN')?.trim();
  const metaPhoneId = Deno.env.get('WHATSAPP_PHONE_ID')?.trim();

  if (metaToken && metaPhoneId) {
    const payload = templateName
      ? {
          messaging_product: 'whatsapp',
          to: digits,
          type: 'template',
          template: {
            name: templateName,
            language: { code: 'en' },
            ...(templateParams && templateParams.length > 0
              ? {
                  components: [
                    {
                      type: 'body',
                      parameters: templateParams.map((p) => ({ type: 'text', text: p })),
                    },
                  ],
                }
              : {}),
          },
        }
      : {
          messaging_product: 'whatsapp',
          to: digits,
          type: 'text',
          text: { body: text },
        };

    try {
      const res = await fetch(
        `https://graph.facebook.com/v21.0/${encodeURIComponent(metaPhoneId)}/messages`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${metaToken}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(12_000),
        },
      );
      return { ok: res.ok, status: res.status, provider: 'meta' };
    } catch {
      return { ok: false, status: 504, provider: 'meta' };
    }
  }

  return { ok: false, status: 501, provider: 'none' };
}
