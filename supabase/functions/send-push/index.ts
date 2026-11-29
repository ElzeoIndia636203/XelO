import { z } from 'npm:zod@3.24.2';
import webpush from 'npm:web-push@3.6.7';
import { adminClient, userClient } from '../_shared/clients.ts';
import { json, readPostJson } from '../_shared/http.ts';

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

  const pubKey = Deno.env.get('VAPID_PUBLIC_KEY')?.trim() ?? '';
  const privKey = Deno.env.get('VAPID_PRIVATE_KEY')?.trim() ?? '';
  const subject = Deno.env.get('VAPID_SUBJECT')?.trim() || 'mailto:support@elzeo.in';

  if (parsed.data.action === 'vapid_public_key') {
    return json({ publicKey: pubKey || null }, 200, origin);
  }

  if (!pubKey || !privKey) {
    return json({ ok: true, skipped: true, reason: 'push_not_configured' }, 200, origin);
  }

  const admin = adminClient();
  const { data: caller } = await admin
    .from('profiles')
    .select('role')
    .eq('id', authData.user.id)
    .maybeSingle<{ role: string }>();

  if (!caller || !['super_admin', 'vc', 'coe', 'dean', 'hod', 'faculty'].includes(caller.role)) {
    return json({ error: 'forbidden' }, 403, origin);
  }

  const { data: subs } = await admin
    .from('push_subscriptions')
    .select('id, endpoint, p256dh, auth')
    .in('user_id', parsed.data.userIds);

  const rows = (subs ?? []) as Array<{ id: string; endpoint: string; p256dh: string; auth: string }>;
  if (rows.length === 0) {
    return json({ ok: true, sent: 0 }, 200, origin);
  }

  webpush.setVapidDetails(subject, pubKey, privKey);
  const msgPayload = JSON.stringify({
    title: parsed.data.title,
    body: parsed.data.body,
    url: parsed.data.url ?? '/app',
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
});
