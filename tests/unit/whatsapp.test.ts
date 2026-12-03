import { describe, expect, it, vi } from 'vitest';
import {
  buildMetaMessagePayload,
  classifyMetaFailure,
  classifyOpenWaFailure,
  maskPhone,
  normalizeWhatsappPhone,
  parseProviderOrder,
  sendWhatsAppMessage,
} from '../../supabase/functions/_shared/whatsapp';
import {
  recordAndAlertWhatsAppHealth,
  type WhatsAppHealthAdminClient,
} from '../../supabase/functions/_shared/whatsappHealth';

describe('Phase 1 WhatsApp helpers', () => {
  it('normalizes valid phone numbers to E.164 digits and rejects invalid ones', () => {
    expect(normalizeWhatsappPhone('9876543210')).toBe('919876543210');
    expect(normalizeWhatsappPhone('09876543210')).toBe('919876543210');
    expect(normalizeWhatsappPhone('+91 98765-43210')).toBe('919876543210');
    expect(normalizeWhatsappPhone('+1 (415) 555-2671')).toBe('14155552671');
    expect(normalizeWhatsappPhone('00447911123456')).toBe('447911123456');

    expect(normalizeWhatsappPhone('')).toBeNull();
    expect(normalizeWhatsappPhone('12345')).toBeNull();
    expect(normalizeWhatsappPhone('000000000000')).toBeNull();
    expect(normalizeWhatsappPhone('12345678901234567')).toBeNull();
  });

  it('masks phone numbers to last 2 digits', () => {
    expect(maskPhone('+919876543210')).toBe('***10');
    expect(maskPhone('12')).toBe('***');
  });

  it('classifies OpenWA HTTP statuses and session-disconnected bodies', () => {
    expect(classifyOpenWaFailure(401, 'Unauthorized')).toEqual({
      reason: 'unauthorized',
      retryable: false,
    });
    expect(classifyOpenWaFailure(429, 'Too many requests')).toEqual({
      reason: 'rate_limited',
      retryable: true,
    });
    expect(classifyOpenWaFailure(422, '{"status":"SCAN_QR_CODE"}')).toEqual({
      reason: 'session_disconnected',
      retryable: true,
    });
    expect(classifyOpenWaFailure(200, 'Session is STOPPED')).toEqual({
      reason: 'session_disconnected',
      retryable: true,
    });
    expect(classifyOpenWaFailure(400, 'chatId is not registered')).toEqual({
      reason: 'invalid_number',
      retryable: false,
    });
    expect(classifyOpenWaFailure(500, 'Internal error')).toEqual({
      reason: 'provider_error',
      retryable: true,
    });
    expect(classifyOpenWaFailure(504, 'Gateway timeout')).toEqual({
      reason: 'timeout',
      retryable: true,
    });
  });

  it('classifies Meta Cloud API error codes', () => {
    expect(classifyMetaFailure(401, JSON.stringify({ error: { code: 190 } }))).toEqual({
      reason: 'unauthorized',
      retryable: false,
    });
    expect(classifyMetaFailure(400, JSON.stringify({ error: { code: 131047 } }))).toEqual({
      reason: 'provider_error',
      retryable: false,
    });
    expect(classifyMetaFailure(400, JSON.stringify({ error: { code: 132000 } }))).toEqual({
      reason: 'provider_error',
      retryable: false,
    });
    expect(classifyMetaFailure(400, JSON.stringify({ error: { code: 131030 } }))).toEqual({
      reason: 'provider_error',
      retryable: false,
    });
    expect(classifyMetaFailure(429, JSON.stringify({ error: { code: 130429 } }))).toEqual({
      reason: 'rate_limited',
      retryable: true,
    });
    expect(classifyMetaFailure(400, JSON.stringify({ error: { code: 131026 } }))).toEqual({
      reason: 'invalid_number',
      retryable: false,
    });
  });

  it('returns no_phone, invalid_number, and not_configured cleanly without throwing', async () => {
    const noPhone = await sendWhatsAppMessage({ phone: '   ', text: 'hi' });
    expect(noPhone).toEqual({
      ok: false,
      status: 400,
      provider: 'none',
      reason: 'no_phone',
      retryable: false,
    });

    const invalid = await sendWhatsAppMessage({ phone: '123', text: 'hi' });
    expect(invalid).toEqual({
      ok: false,
      status: 400,
      provider: 'none',
      reason: 'invalid_number',
      retryable: false,
    });

    const unconfigured = await sendWhatsAppMessage({ phone: '9876543210', text: 'hi' });
    expect(unconfigured).toEqual({
      ok: false,
      status: 501,
      provider: 'none',
      reason: 'not_configured',
      retryable: false,
    });
  });

  it('triggers in-app notify on degraded and recovery transitions with 1/hr throttle', async () => {
    const rpcMock = vi.fn(async (fn: string) => {
      if (fn === 'record_whatsapp_send_result') {
        return {
          data: { previous_status: 'healthy', status: 'degraded', consecutive_failures: 3 },
          error: null,
        };
      }
      if (fn === 'mark_whatsapp_alert_sent') {
        return { data: true, error: null };
      }
      return { data: null, error: null };
    });

    const mockAdmin: WhatsAppHealthAdminClient = {
      rpc: rpcMock,
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: async () => ({
              data: [{ id: 'sa-1', email: 'admin@elzeo.in', full_name: 'Admin' }],
              error: null,
            }),
          }),
        }),
      }),
    };

    await recordAndAlertWhatsAppHealth(mockAdmin, {
      provider: 'openwa',
      ok: false,
      reason: 'session_disconnected',
    });

    expect(rpcMock).toHaveBeenCalledWith('mark_whatsapp_alert_sent', { p_provider: 'openwa' });
    expect(rpcMock).toHaveBeenCalledWith(
      'notify',
      expect.objectContaining({
        p_user_id: 'sa-1',
        p_kind: 'whatsapp_health',
      }),
    );
  });

  it('builds Meta authentication vs utility template payloads and parses provider order', () => {
    expect(parseProviderOrder(undefined)).toEqual(['openwa', 'meta']);
    expect(parseProviderOrder('meta, openwa, invalid, meta')).toEqual(['meta', 'openwa']);

    const authPayload = buildMetaMessagePayload({
      digits: '919876543210',
      text: 'OTP 123456',
      templateName: 'xeio_otp',
      templateParams: ['123456'],
      templateCategory: 'authentication',
      templateLang: 'en_US',
    }) as { template: { language: { code: string }; components: Array<{ type: string; sub_type?: string; index?: string }> } };

    expect(authPayload.template.language.code).toBe('en_US');
    expect(authPayload.template.components).toHaveLength(2);
    expect(authPayload.template.components[0]?.type).toBe('body');
    expect(authPayload.template.components[1]).toMatchObject({
      type: 'button',
      sub_type: 'url',
      index: '0',
    });

    const utilPayload = buildMetaMessagePayload({
      digits: '919876543210',
      text: 'OTP 123456',
      templateName: 'xeio_otp',
      templateParams: ['123456'],
      templateCategory: 'utility',
    }) as { template: { language: { code: string }; components: Array<{ type: string }> } };

    expect(utilPayload.template.language.code).toBe('en');
    expect(utilPayload.template.components).toHaveLength(1);
  });

  it('retries once on 5xx/timeout and falls back to next provider on retryable failure', async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      calls.push(u);
      if (u.includes('openwa.local')) {
        return new Response('{"status":"SCAN_QR_CODE"}', { status: 422 });
      }
      if (calls.filter((c) => c.includes('graph.facebook.com')).length === 1) {
        return new Response('Server error', { status: 500 });
      }
      return new Response('{"messages":[{"id":"m1"}]}', { status: 200 });
    });

    const out = await sendWhatsAppMessage({
      phone: '9876543210',
      text: 'OTP 123456',
      envOverride: {
        WHATSAPP_PROVIDER_ORDER: 'openwa,meta',
        OPENWA_URL: 'https://openwa.local',
        OPENWA_API_KEY: 'k',
        OPENWA_SESSION: 'default',
        WHATSAPP_TOKEN: 't',
        WHATSAPP_PHONE_ID: '123',
      },
      fetchImpl: fetchMock as unknown as typeof import('../../supabase/functions/_shared/http').fetchWithTimeout,
      jitterMs: () => 0,
    });

    expect(out.ok).toBe(true);
    expect(out.provider).toBe('meta');
    // 1 openwa (422 non-5xx -> no same-provider retry, fallback to meta) + 2 meta (500 -> retry -> 200)
    expect(calls).toHaveLength(3);
  });
});
