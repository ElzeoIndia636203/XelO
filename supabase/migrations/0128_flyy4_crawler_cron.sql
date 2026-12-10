-- 0128_flyy4_crawler_cron.sql
-- Schedule 24-hour FLYY4 certification crawler via pg_cron + pg_net (skipped if absent, e.g. PGlite).

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN
    PERFORM cron.unschedule('xeio-sync-flyy4-certs-daily')
    WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'xeio-sync-flyy4-certs-daily');

    PERFORM cron.schedule(
      'xeio-sync-flyy4-certs-daily',
      '0 0 * * *',
      $cron$
      SELECT net.http_post(
        url := current_setting('app.settings.supabase_url', true) || '/functions/v1/sync-flyy4-certs',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-cron-secret', coalesce(current_setting('app.settings.cron_secret', true), '')
        ),
        body := '{"url":"https://flyy4.com","source":"cron_24h"}'::jsonb
      );
      $cron$
    );
  END IF;
EXCEPTION
  WHEN OTHERS THEN
    NULL;
END;
$$;
