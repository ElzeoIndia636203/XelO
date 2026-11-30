import { z } from 'npm:zod@3.24.2';
import { adminClient } from '../_shared/clients.ts';
import { json, readPostJson } from '../_shared/http.ts';
import { isWhatsAppConfigured, sendWhatsAppMessage } from '../_shared/whatsapp.ts';

const WebhookSchema = z.object({
  record: z.object({
    id: z.string().uuid(),
  }),
});

// Human-readable labels for notification kinds
const KIND_LABELS: Record<string, string> = {
  lab_started: '🔬 Lab Started',
  attendance_marked: '📋 Attendance',
  post_test_unlocked: '🔓 Post-test Unlocked',
  hint: '💡 Hint from Faculty',
  class_announcement: '📢 Announcement',
  class_task: '📝 New Task',
  class_resource: '📎 New Resource',
  lab_marks_updated: '✅ Viva Marks',
  instant_test: '💻 Coding Test',
  instant_test_finalized: '🏁 Test Results',
  instant_join_approved: '✅ Join Approved',
  instant_join_declined: '❌ Join Declined',
  instant_reset: '🔄 Test Reset',
  instant_terminated: '🚫 Test Terminated',
  endsem_scheduled: '🗓️ End-sem Scheduled',
  final_marks_published: '🎓 Final Marks Published',
  session_plan_updated: '📅 Schedule Updated',
  class_join_approved: '✅ Course Joined',
  class_join_declined: '❌ Join Declined',
  hod_no_attendance: '📆 No-attendance Day',
  meeting_request: '📅 Meeting Request',
  meeting_response: '📅 Meeting Response',
};

function buildAppLink(siteUrl: string, link: string | null | undefined): string {
  const base = siteUrl.replace(/\/+$/, '');
  const trimmed = (link ?? '').trim();
  if (!trimmed || !trimmed.startsWith('/')) return `${base}/app`;
  if (trimmed === '/app' || trimmed.startsWith('/app/')) return `${base}${trimmed}`;
  return `${base}/app${trimmed}`;
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get('origin');
  const parsedBody = await readPostJson<unknown>(req);
  if (!parsedBody.ok) return parsedBody.res;

  // Auth: webhook secret or service role key
  const webhookSecret = Deno.env.get('NOTIFICATION_WEBHOOK_SECRET')?.trim() ?? '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim() ?? '';
  const providedSecret = req.headers.get('x-webhook-secret')?.trim() ?? '';
  const bearerToken = (req.headers.get('authorization') ?? '').replace(/^bearer /i, '').trim();

  if (
    !(Boolean(webhookSecret) && providedSecret === webhookSecret) &&
    !(Boolean(serviceKey) && bearerToken === serviceKey)
  ) {
    return json({ error: 'forbidden' }, 401, origin);
  }

  if (!isWhatsAppConfigured()) {
    return json({ ok: true, skipped: true, reason: 'whatsapp_not_configured' }, 200, origin);
  }

  const parsed = WebhookSchema.safeParse(parsedBody.data);
  if (!parsed.success) return json({ error: 'invalid_input' }, 400, origin);

  const admin = adminClient();

  // Fetch the notification
  const { data: notif } = await admin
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

  if (!notif) return json({ ok: true, skipped: true, reason: 'notification_not_found' }, 200, origin);

  // Fetch recipient — must have phone + whatsapp_opt_in
  const { data: profile } = await admin
    .from('profiles')
    .select('phone, whatsapp_opt_in, active')
    .eq('id', notif.user_id)
    .maybeSingle<{ phone: string | null; whatsapp_opt_in: boolean; active: boolean }>();

  if (!profile?.active || !profile.phone || !profile.whatsapp_opt_in) {
    return json({ ok: true, skipped: true, reason: 'recipient_not_eligible' }, 200, origin);
  }

  const siteUrl = Deno.env.get('SITE_URL')?.trim() || 'https://xelo.dev-elzeo.workers.dev';
  const actionUrl = buildAppLink(siteUrl, notif.link);
  const kindLabel = KIND_LABELS[notif.kind] ?? '🔔 XeIO';

  const msgText = `${kindLabel}\n${notif.title}\n${notif.body ? notif.body + '\n' : ''}${actionUrl}`;

  const result = await sendWhatsAppMessage({ phone: profile.phone, text: msgText });

  return json({ ok: result.ok, provider: result.provider }, result.ok ? 200 : 502, origin);
});
