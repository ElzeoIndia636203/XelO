import { adminClient } from '../_shared/clients.ts';
import { fetchWithTimeout, json, withHandler } from '../_shared/http.ts';
import { timingSafeEqual } from '../_shared/security.ts';
import {
  recordAndAlertWhatsAppHealth,
  type WhatsAppHealthAdminClient,
} from '../_shared/whatsappHealth.ts';

function isAuthorized(req: Request): boolean {
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim() ?? '';
  const cronSecret = Deno.env.get('WHATSAPP_HEALTH_SECRET')?.trim() ?? '';
  const bearer = (req.headers.get('authorization') ?? '').replace(/^bearer /i, '').trim();
  const headerSecret = req.headers.get('x-cron-secret')?.trim() ?? '';

  if (serviceKey && bearer && timingSafeEqual(bearer, serviceKey)) return true;
  if (cronSecret && headerSecret && timingSafeEqual(headerSecret, cronSecret)) return true;
  return false;
}

Deno.serve(withHandler(async (req: Request, { origin }) => {
  if (!isAuthorized(req)) {
    return json({ error: 'forbidden' }, 401, origin);
  }

  const openWaUrl = Deno.env.get('OPENWA_URL')?.trim().replace(/\/+$/, '') ?? '';
  const openWaKey = Deno.env.get('OPENWA_API_KEY')?.trim() ?? '';
  const openWaSession = Deno.env.get('OPENWA_SESSION')?.trim() ?? '';

  if (!openWaUrl || !openWaKey || !openWaSession) {
    return json({ ok: true, skipped: true, reason: 'openwa_not_configured' }, 200, origin);
  }

  const admin = adminClient() as unknown as WhatsAppHealthAdminClient;
  let sessionReady = false;
  let sessionState = 'unknown';
  let failureReason = 'session_disconnected';

  try {
    const statusRes = await fetchWithTimeout(
      `${openWaUrl}/api/sessions/${encodeURIComponent(openWaSession)}`,
      {
        method: 'GET',
        headers: { 'x-api-key': openWaKey },
      },
      8_000,
    );

    if (statusRes.status === 401 || statusRes.status === 403) {
      failureReason = 'unauthorized';
    } else if (statusRes.ok) {
      const body = (await statusRes.json().catch(() => ({}))) as { status?: string };
      sessionState = String(body?.status ?? '').toUpperCase();
      sessionReady = sessionState === 'WORKING' || sessionState === 'CONNECTED';
    }
  } catch {
    failureReason = 'timeout';
  }

  if (sessionReady) {
    await recordAndAlertWhatsAppHealth(admin, {
      provider: 'openwa',
      ok: true,
      reason: 'ok',
    });
    return json({ ok: true, provider: 'openwa', status: 'healthy', sessionState }, 200, origin);
  }

  await recordAndAlertWhatsAppHealth(admin, {
    provider: 'openwa',
    ok: false,
    reason: failureReason,
  });

  // Attempt automatic session start/restart if not unauthorized
  let restartAttempted = false;
  let restartOk = false;
  if (failureReason !== 'unauthorized') {
    restartAttempted = true;
    try {
      const startRes = await fetchWithTimeout(
        `${openWaUrl}/api/sessions/${encodeURIComponent(openWaSession)}/start`,
        {
          method: 'POST',
          headers: { 'x-api-key': openWaKey },
        },
        8_000,
      );
      restartOk = startRes.ok;
    } catch {
      restartOk = false;
    }
  }

  return json(
    {
      ok: false,
      provider: 'openwa',
      status: 'degraded',
      reason: failureReason,
      sessionState,
      restartAttempted,
      restartOk,
    },
    200,
    origin,
  );
}));
