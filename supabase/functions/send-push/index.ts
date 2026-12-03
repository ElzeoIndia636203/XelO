import { z } from 'npm:zod@3.24.2';
import webpush from 'npm:web-push@3.6.7';
import { adminClient, userClient } from '../_shared/clients.ts';
import { json, readJsonBody, withHandler } from '../_shared/http.ts';
import { validateSafeAppPath } from '../_shared/security.ts';

const VapidQuerySchema = z.object({
  action: z.literal('vapid_public_key'),
});

const NotifySchema = z.object({
  action: z.literal('notify'),
  userIds: z.array(z.string().uuid()).min(1).max(200),
  title: z.string().min(1).max(120),
  body: z.string().min(1).max(300),
  url: z.string().max(240).optional(),
});

const RequestSchema = z.discriminatedUnion('action', [VapidQuerySchema, NotifySchema]);

Deno.serve(withHandler(async (req: Request, { origin }) => {
  const parsedBody = await readJsonBody<unknown>(req, 64 * 1024);
  if (!parsedBody.ok) return parsedBody.res;

  const authHeader = req.headers.get('authorization');
  if (!authHeader) return json({ error: 'forbidden' }, 401, origin);

  const parsed = RequestSchema.safeParse(parsedBody.data);
  if (!parsed.success) return json({ error: 'invalid_input' }, 400, origin);

  const uClient = userClient(authHeader);
  const { data: authData, error: authErr } = await uClient.auth.getUser();
  if (authErr || !authData.user) return json({ error: 'forbidden' }, 401, origin);

  const admin = adminClient();
  const { data: caller } = await admin
    .from('profiles')
    .select('id, role, roles, institution_id, active')
    .eq('id', authData.user.id)
    .maybeSingle<{ id: string; role: string; roles: string[] | null; institution_id: string | null; active: boolean }>();

  if (!caller || !caller.active) {
    return json({ error: 'forbidden' }, 403, origin);
  }

  const pubKey = Deno.env.get('VAPID_PUBLIC_KEY')?.trim() ?? '';
  const privKey = Deno.env.get('VAPID_PRIVATE_KEY')?.trim() ?? '';
  const subject = Deno.env.get('VAPID_SUBJECT')?.trim() || 'mailto:support@elzeo.in';

  if (parsed.data.action === 'vapid_public_key') {
    return json({ publicKey: pubKey || null }, 200, origin);
  }

  // Validate url: must be same-origin relative path starting with /app
  let safeUrl = '/app';
  if (parsed.data.url !== undefined) {
    const validated = validateSafeAppPath(parsed.data.url);
    if (!validated) {
      return json({ error: 'invalid_input' }, 400, origin);
    }
    safeUrl = validated;
  }

  const allowedStaffRoles = ['super_admin', 'vc', 'coe', 'dean', 'hod', 'faculty'];
  const hasStaffRole =
    allowedStaffRoles.includes(caller.role) ||
    (Array.isArray(caller.roles) && caller.roles.some((r) => allowedStaffRoles.includes(r)));

  if (!hasStaffRole) {
    return json({ error: 'forbidden' }, 403, origin);
  }

  // Per-caller rate limit
  const { data: rateOk } = await admin.rpc('check_push_rate_limit', {
    p_user_id: caller.id,
    p_limit: 30,
    p_window_seconds: 60,
  });
  if (rateOk === false) {
    return json({ error: 'rate_limited' }, 429, origin);
  }

  // Scope target userIds to caller's institution / taught courses
  const { data: scopedIds, error: scopeErr } = await admin.rpc('filter_push_target_users', {
    p_actor_id: caller.id,
    p_user_ids: parsed.data.userIds,
  });
  if (scopeErr) {
    return json({ error: 'forbidden' }, 403, origin);
  }

  const targetIds = (scopedIds ?? []) as string[];
  if (targetIds.length === 0) {
    return json({ ok: true, sent: 0 }, 200, origin);
  }

  if (!pubKey || !privKey) {
    return json({ ok: true, skipped: true, reason: 'push_not_configured' }, 200, origin);
  }

  const { data: subs } = await admin
    .from('push_subscriptions')
    .select('id, endpoint, p256dh, auth')
    .in('user_id', targetIds);

  const rows = (subs ?? []) as Array<{ id: string; endpoint: string; p256dh: string; auth: string }>;
  if (rows.length === 0) {
    return json({ ok: true, sent: 0 }, 200, origin);
  }

  webpush.setVapidDetails(subject, pubKey, privKey);
  const msgPayload = JSON.stringify({
    title: parsed.data.title,
    body: parsed.data.body,
    url: safeUrl,
  });

  let sent = 0;
  for (const sub of rows) {
    try {
      await webpush.sendNotification(
        {
          endpoint: sub.endpoint,
          keys: { p256dh: sub.p256dh, auth: sub.auth },
        },
        msgPayload,
      );
      sent += 1;
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) {
        await admin.from('push_subscriptions').delete().eq('id', sub.id);
      }
    }
  }

  return json({ ok: true, sent }, 200, origin);
}));
