import { z } from 'npm:zod@3.24.2';
import { adminClient } from '../_shared/clients.ts';
import { json, readJsonBody, withHandler } from '../_shared/http.ts';
import { timingSafeEqual } from '../_shared/security.ts';

const BodySchema = z.object({
  retentionDays: z.number().int().min(1).max(3650).optional(),
}).optional();

const DEFAULT_RETENTION_DAYS = 90;

Deno.serve(withHandler(async (req: Request, { origin }) => {
  const parsedBody = await readJsonBody<unknown>(req, 64 * 1024);
  if (!parsedBody.ok) {
    return parsedBody.res;
  }

  const parsed = BodySchema.safeParse(parsedBody.data);
  if (!parsed.success) {
    return json({ error: 'invalid_input' }, 400, origin);
  }

  const cronSecret = Deno.env.get('NOTIFICATION_WEBHOOK_SECRET')?.trim() ?? '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim() ?? '';
  const providedSecret = req.headers.get('x-webhook-secret')?.trim() ?? '';
  const authHeader = req.headers.get('authorization')?.trim() ?? '';
  const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';

  const secretOk = Boolean(cronSecret) && timingSafeEqual(providedSecret, cronSecret);
  const serviceOk = Boolean(serviceKey) && timingSafeEqual(bearerToken, serviceKey);
  if (!secretOk && !serviceOk) {
    return json({ error: 'forbidden' }, 403, origin);
  }

  const retentionDays = parsed.data?.retentionDays ?? DEFAULT_RETENTION_DAYS;
  const admin = adminClient();

  // Also run rate_limits cleanup on the same schedule
  await admin.rpc('cleanup_rate_limits', { p_older_than_minutes: 120 });

  const { data: candidates, error: candErr } = await admin.rpc('get_proctor_purge_candidates', {
    p_retention_days: retentionDays,
  });

  if (candErr) {
    return json({ error: 'purge_query_failed' }, 500, origin);
  }

  const rows = (candidates ?? []) as Array<{ student_id: string; cutoff_at: string }>;
  let deletedCount = 0;
  let studentsPurged = 0;

  for (const row of rows) {
    const cutoffMs = new Date(row.cutoff_at).getTime();
    const { data: listed, error: listErr } = await admin.storage
      .from('proctor')
      .list(row.student_id, { limit: 1000 });

    if (listErr || !listed || listed.length === 0) continue;

    const expiredPaths = listed
      .filter((obj) => {
        const ts = obj.created_at ? new Date(obj.created_at).getTime() : 0;
        return obj.name && (ts === 0 || ts <= cutoffMs);
      })
      .map((obj) => `${row.student_id}/${obj.name}`);

    if (expiredPaths.length === 0) continue;

    for (let i = 0; i < expiredPaths.length; i += 100) {
      const batch = expiredPaths.slice(i, i + 100);
      const { error: remErr } = await admin.storage.from('proctor').remove(batch);
      if (!remErr) {
        deletedCount += batch.length;
      }
    }
    studentsPurged += 1;
  }

  await admin.from('audit_log').insert({
    action: 'proctor_media_purge',
    object_type: 'storage_bucket',
    detail: {
      bucket: 'proctor',
      retention_days: retentionDays,
      students_checked: rows.length,
      students_purged: studentsPurged,
      deleted_count: deletedCount,
    },
  });

  return json(
    {
      ok: true,
      retention_days: retentionDays,
      students_checked: rows.length,
      students_purged: studentsPurged,
      deleted_count: deletedCount,
    },
    200,
    origin,
  );
}));
