import { fetchWithTimeout } from './http.ts';
import {
  recordAndAlertWhatsAppHealth,
  type WhatsAppHealthAdminClient,
} from './whatsappHealth.ts';

export type WhatsAppProvider = 'openwa' | 'meta';

export type WhatsAppFailureReason =
  | 'ok'
  | 'no_phone'
  | 'not_configured'
  | 'session_disconnected'
  | 'unauthorized'
  | 'rate_limited'
  | 'timeout'
  | 'provider_error'
  | 'invalid_number';

export interface WhatsAppSendResult {
  ok: boolean;
  status: number;
  provider: WhatsAppProvider | 'none';
  reason: WhatsAppFailureReason;
  retryable: boolean;
}

export function maskPhone(raw: string): string {
  const digits = raw.replace(/[^0-9]/g, '');
  if (digits.length <= 2) return '***';
  return `***${digits.slice(-2)}`;
}

/**
 * Normalize phone input into E.164 digits (without leading '+').
 * Defaults 10-digit Indian numbers and 11-digit 0-prefixed numbers to country code 91.
 * Returns null if the resulting number is not valid E.164 (8-15 digits, leading 1-9).
 */
export function normalizeWhatsappPhone(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let digits = trimmed.replace(/[^0-9+]/g, '');
  if (digits.startsWith('+')) digits = digits.slice(1);
  if (digits.startsWith('00')) digits = digits.slice(2);
  digits = digits.replace(/[^0-9]/g, '');
  if (!digits || /^0+$/.test(digits)) return null;
  if (digits.length === 11 && digits.startsWith('0') && !digits.startsWith('00')) {
    digits = `91${digits.slice(1)}`;
  } else if (digits.length === 10 && !digits.startsWith('0')) {
    digits = `91${digits}`;
  }
  if (!/^[1-9]\d{7,14}$/.test(digits)) return null;
  return digits;
}

export function normalizeWhatsappDigits(raw: string): string {
  return normalizeWhatsappPhone(raw) ?? '';
}

export function parseProviderOrder(raw?: string): WhatsAppProvider[] {
  const items = (raw || 'openwa,meta')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s): s is WhatsAppProvider => s === 'openwa' || s === 'meta');
  const unique = Array.from(new Set(items));
  return unique.length > 0 ? unique : ['openwa', 'meta'];
}

export function classifyOpenWaFailure(
  status: number,
  bodyText: string,
): { reason: WhatsAppFailureReason; retryable: boolean } {
  if (status === 401 || status === 403) {
    return { reason: 'unauthorized', retryable: false };
  }
  if (status === 429) {
    return { reason: 'rate_limited', retryable: true };
  }
  if (status === 504) {
    return { reason: 'timeout', retryable: true };
  }
  if (
    status === 404 ||
    status === 409 ||
    status === 422 ||
    status === 503 ||
    /scan_qr|stopped|starting|failed|disconnected|not connected|session.*not|qr/i.test(bodyText)
  ) {
    return { reason: 'session_disconnected', retryable: true };
  }
  if (status === 400 && /invalid|not registered|chatid|phone|number/i.test(bodyText)) {
    return { reason: 'invalid_number', retryable: false };
  }
  if (status >= 500) {
    return { reason: 'provider_error', retryable: true };
  }
  return { reason: 'provider_error', retryable: false };
}

export function classifyMetaFailure(
  status: number,
  bodyText: string,
): { reason: WhatsAppFailureReason; retryable: boolean } {
  let code: number | null = null;
  try {
    const parsed = JSON.parse(bodyText) as { error?: { code?: number } };
    if (typeof parsed?.error?.code === 'number') {
      code = parsed.error.code;
    }
  } catch {
    // Non-JSON body
  }

  if (code === 190 || status === 401 || status === 403) {
    return { reason: 'unauthorized', retryable: false };
  }
  if (code === 131047 || code === 132000 || code === 131030) {
    return { reason: 'provider_error', retryable: false };
  }
  if (status === 429 || code === 80007 || code === 130429 || code === 131048 || code === 131056) {
    return { reason: 'rate_limited', retryable: true };
  }
  if (code === 131026 || (code === 100 && /phone|recipient|number/i.test(bodyText))) {
    return { reason: 'invalid_number', retryable: false };
  }
  if (status === 504) {
    return { reason: 'timeout', retryable: true };
  }
  if (status >= 500) {
    return { reason: 'provider_error', retryable: true };
  }
  return { reason: 'provider_error', retryable: false };
}

export function buildMetaMessagePayload({
  digits,
  text,
  templateName,
  templateParams,
  templateCategory,
  templateLang = 'en',
}: {
  digits: string;
  text: string;
  templateName?: string;
  templateParams?: string[];
  templateCategory?: string;
  templateLang?: string;
}): Record<string, unknown> {
  if (!templateName) {
    return {
      messaging_product: 'whatsapp',
      to: digits,
      type: 'text',
      text: { body: text },
    };
  }

  const params = (templateParams ?? []).map((p) => ({ type: 'text', text: p }));
  const components: Array<Record<string, unknown>> = [];
  if (params.length > 0) {
    components.push({
      type: 'body',
      parameters: params,
    });
    if ((templateCategory ?? '').trim().toLowerCase() === 'authentication') {
      components.push({
        type: 'button',
        sub_type: 'url',
        index: '0',
        parameters: params,
      });
    }
  }

  return {
    messaging_product: 'whatsapp',
    to: digits,
    type: 'template',
    template: {
      name: templateName,
      language: { code: templateLang || 'en' },
      ...(components.length > 0 ? { components } : {}),
    },
  };
}

function getEnv(key: string, envOverride?: Record<string, string>): string {
  if (envOverride && Object.prototype.hasOwnProperty.call(envOverride, key)) {
    return String(new Map(Object.entries(envOverride)).get(key) ?? '').trim();
  }
  const d = (globalThis as { Deno?: { env?: { get?: (k: string) => string | undefined } } }).Deno;
  return d?.env?.get?.(key)?.trim() ?? '';
}

function logFailure(opts: {
  requestId: string;
  provider: WhatsAppProvider | 'none';
  status: number;
  reason: WhatsAppFailureReason;
  phone: string;
  body: string;
}) {
  console.error(
    JSON.stringify({
      event: 'whatsapp_send_failed',
      requestId: opts.requestId,
      provider: opts.provider,
      status: opts.status,
      reason: opts.reason,
      phone: maskPhone(opts.phone),
      body: opts.body.slice(0, 200),
    }),
  );
}

export function isWhatsAppConfigured(envOverride?: Record<string, string>): boolean {
  const hasOpenWa = Boolean(
    getEnv('OPENWA_URL', envOverride) &&
      getEnv('OPENWA_API_KEY', envOverride) &&
      getEnv('OPENWA_SESSION', envOverride),
  );
  const hasMeta = Boolean(
    getEnv('WHATSAPP_TOKEN', envOverride) && getEnv('WHATSAPP_PHONE_ID', envOverride),
  );
  return hasOpenWa || hasMeta;
}

function shouldRetrySameProvider(res: WhatsAppSendResult): boolean {
  return res.reason === 'timeout' || res.status >= 500;
}

export async function sendWhatsAppMessage({
  phone,
  text,
  templateName,
  templateParams,
  admin,
  envOverride,
  fetchImpl = fetchWithTimeout,
  jitterMs = () => 150 + Math.floor(Math.random() * 200),
  totalBudgetMs = 15_000,
}: {
  phone: string;
  text: string;
  templateName?: string;
  templateParams?: string[];
  admin?: WhatsAppHealthAdminClient;
  envOverride?: Record<string, string>;
  fetchImpl?: typeof fetchWithTimeout;
  jitterMs?: () => number;
  totalBudgetMs?: number;
}): Promise<WhatsAppSendResult> {
  const requestId = crypto.randomUUID();
  if (!phone || !phone.trim()) {
    return { ok: false, status: 400, provider: 'none', reason: 'no_phone', retryable: false };
  }

  const digits = normalizeWhatsappPhone(phone);
  if (!digits) {
    logFailure({
      requestId,
      provider: 'none',
      status: 400,
      reason: 'invalid_number',
      phone,
      body: 'invalid_e164_phone',
    });
    return { ok: false, status: 400, provider: 'none', reason: 'invalid_number', retryable: false };
  }

  const deadlineMs = Date.now() + totalBudgetMs;
  const order = parseProviderOrder(getEnv('WHATSAPP_PROVIDER_ORDER', envOverride));

  const openWaUrl = getEnv('OPENWA_URL', envOverride).replace(/\/+$/, '');
  const openWaKey = getEnv('OPENWA_API_KEY', envOverride);
  const openWaSession = getEnv('OPENWA_SESSION', envOverride);

  const metaToken = getEnv('WHATSAPP_TOKEN', envOverride);
  const metaPhoneId = getEnv('WHATSAPP_PHONE_ID', envOverride);
  const templateCategory = getEnv('WHATSAPP_OTP_TEMPLATE_CATEGORY', envOverride);
  const templateLang = getEnv('WHATSAPP_OTP_TEMPLATE_LANG', envOverride) || 'en';

  const sendViaOpenWaOnce = async (timeoutMs: number): Promise<WhatsAppSendResult> => {
    try {
      const res = await fetchImpl(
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
        },
        timeoutMs,
      );
      if (res.ok) {
        return { ok: true, status: res.status, provider: 'openwa', reason: 'ok', retryable: false };
      }
      const bodyText = await res.text().catch(() => '');
      const { reason, retryable } = classifyOpenWaFailure(res.status, bodyText);
      logFailure({ requestId, provider: 'openwa', status: res.status, reason, phone: digits, body: bodyText });
      return { ok: false, status: res.status, provider: 'openwa', reason, retryable };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'timeout';
      logFailure({ requestId, provider: 'openwa', status: 504, reason: 'timeout', phone: digits, body: msg });
      return { ok: false, status: 504, provider: 'openwa', reason: 'timeout', retryable: true };
    }
  };

  const sendViaMetaOnce = async (timeoutMs: number): Promise<WhatsAppSendResult> => {
    const payload = buildMetaMessagePayload({
      digits,
      text,
      templateName,
      templateParams,
      templateCategory,
      templateLang,
    });
    try {
      const res = await fetchImpl(
        `https://graph.facebook.com/v21.0/${encodeURIComponent(metaPhoneId)}/messages`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${metaToken}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify(payload),
        },
        timeoutMs,
      );
      if (res.ok) {
        return { ok: true, status: res.status, provider: 'meta', reason: 'ok', retryable: false };
      }
      const bodyText = await res.text().catch(() => '');
      const { reason, retryable } = classifyMetaFailure(res.status, bodyText);
      logFailure({ requestId, provider: 'meta', status: res.status, reason, phone: digits, body: bodyText });
      return { ok: false, status: res.status, provider: 'meta', reason, retryable };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'timeout';
      logFailure({ requestId, provider: 'meta', status: 504, reason: 'timeout', phone: digits, body: msg });
      return { ok: false, status: 504, provider: 'meta', reason: 'timeout', retryable: true };
    }
  };

  let lastResult: WhatsAppSendResult | null = null;

  for (const provider of order) {
    const configured =
      provider === 'openwa'
        ? Boolean(openWaUrl && openWaKey && openWaSession)
        : Boolean(metaToken && metaPhoneId);
    if (!configured) continue;

    const sendOnce = provider === 'openwa' ? sendViaOpenWaOnce : sendViaMetaOnce;
    const rem1 = deadlineMs - Date.now();
    if (rem1 <= 0) {
      lastResult = { ok: false, status: 504, provider, reason: 'timeout', retryable: true };
      break;
    }

    let result = await sendOnce(Math.min(7_500, rem1));
    if (!result.ok && shouldRetrySameProvider(result)) {
      const waitMs = Math.max(0, jitterMs());
      const rem2 = deadlineMs - Date.now() - waitMs;
      if (rem2 > 200) {
        if (waitMs > 0) {
          await new Promise((r) => setTimeout(r, waitMs));
        }
        result = await sendOnce(Math.min(7_500, rem2));
      }
    }

    await recordAndAlertWhatsAppHealth(admin, {
      provider,
      ok: result.ok,
      reason: result.reason,
    }, fetchImpl);

    if (result.ok) {
      return result;
    }

    lastResult = result;
    if (!result.retryable) {
      return result;
    }
  }

  if (lastResult) {
    return lastResult;
  }

  logFailure({
    requestId,
    provider: 'none',
    status: 501,
    reason: 'not_configured',
    phone: digits,
    body: 'no_provider_configured',
  });
  return { ok: false, status: 501, provider: 'none', reason: 'not_configured', retryable: false };
}
