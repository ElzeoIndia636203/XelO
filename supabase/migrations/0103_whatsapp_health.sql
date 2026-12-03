-- Phase 2: WhatsApp health tracking, circuit breaker, alert throttling, and 5-minute pg_cron schedule

CREATE TABLE IF NOT EXISTS public.whatsapp_health (
  provider text PRIMARY KEY,
  status text NOT NULL DEFAULT 'healthy' CHECK (status IN ('healthy', 'degraded')),
  consecutive_failures integer NOT NULL DEFAULT 0,
  last_ok_at timestamptz,
  last_error_at timestamptz,
  last_reason text,
  last_alert_at timestamptz
);

ALTER TABLE public.whatsapp_health ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS whatsapp_health_super_admin_read ON public.whatsapp_health;
CREATE POLICY whatsapp_health_super_admin_read
  ON public.whatsapp_health
  FOR SELECT
  TO authenticated
  USING (public.is_super_admin());

CREATE OR REPLACE FUNCTION public.record_whatsapp_send_result(
  p_provider text,
  p_ok boolean,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_prev_status text := 'healthy';
  v_row public.whatsapp_health%ROWTYPE;
BEGIN
  IF coalesce(trim(p_provider), '') = '' OR p_provider = 'none' THEN
    RETURN jsonb_build_object('skipped', true);
  END IF;

  SELECT status INTO v_prev_status
  FROM public.whatsapp_health
  WHERE provider = p_provider
  FOR UPDATE;

  IF NOT FOUND THEN
    v_prev_status := 'healthy';
  END IF;

  IF p_ok THEN
    INSERT INTO public.whatsapp_health (
      provider, status, consecutive_failures, last_ok_at, last_reason
    ) VALUES (
      p_provider, 'healthy', 0, now(), 'ok'
    )
    ON CONFLICT (provider) DO UPDATE
      SET status = 'healthy',
          consecutive_failures = 0,
          last_ok_at = now(),
          last_reason = 'ok'
    RETURNING * INTO v_row;
  ELSE
    INSERT INTO public.whatsapp_health (
      provider, status, consecutive_failures, last_error_at, last_reason
    ) VALUES (
      p_provider, 'healthy', 1, now(), left(coalesce(nullif(trim(p_reason), ''), 'provider_error'), 80)
    )
    ON CONFLICT (provider) DO UPDATE
      SET consecutive_failures = public.whatsapp_health.consecutive_failures + 1,
          status = CASE
            WHEN public.whatsapp_health.consecutive_failures + 1 >= 3 THEN 'degraded'
            ELSE public.whatsapp_health.status
          END,
          last_error_at = now(),
          last_reason = left(coalesce(nullif(trim(p_reason), ''), 'provider_error'), 80)
    RETURNING * INTO v_row;
  END IF;

  RETURN jsonb_build_object(
    'provider', v_row.provider,
    'previous_status', v_prev_status,
    'status', v_row.status,
    'consecutive_failures', v_row.consecutive_failures,
    'last_alert_at', v_row.last_alert_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_whatsapp_alert_sent(p_provider text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.whatsapp_health
  SET last_alert_at = now()
  WHERE provider = p_provider
    AND (last_alert_at IS NULL OR last_alert_at <= now() - interval '1 hour');
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.whatsapp_is_available()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total integer;
  v_healthy integer;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE status = 'healthy')
  INTO v_total, v_healthy
  FROM public.whatsapp_health;

  IF v_total = 0 THEN
    RETURN true;
  END IF;
  RETURN v_healthy > 0;
END;
$$;

REVOKE ALL ON FUNCTION public.record_whatsapp_send_result(text, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_whatsapp_send_result(text, boolean, text) TO service_role;

REVOKE ALL ON FUNCTION public.mark_whatsapp_alert_sent(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_whatsapp_alert_sent(text) TO service_role;

REVOKE ALL ON FUNCTION public.whatsapp_is_available() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_is_available() TO service_role;

-- Schedule whatsapp-health every 5 minutes via pg_cron + pg_net when available
DO $$
DECLARE
  v_url text := current_setting('app.settings.supabase_url', true);
  v_key text := current_setting('app.settings.service_role_key', true);
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net')
     AND coalesce(v_url, '') <> ''
     AND coalesce(v_key, '') <> '' THEN
    PERFORM cron.schedule(
      'xeio_whatsapp_health_5m',
      '*/5 * * * *',
      format(
        $job$SELECT net.http_post(url := %L, headers := %L::jsonb, body := '{}'::jsonb);$job$,
        rtrim(v_url, '/') || '/functions/v1/whatsapp-health',
        jsonb_build_object('authorization', 'Bearer ' || v_key, 'content-type', 'application/json')::text
      )
    );
  END IF;
EXCEPTION
  WHEN undefined_function OR insufficient_privilege OR invalid_schema_name THEN
    NULL;
END;
$$;
