-- Phase 1: Shared atomic rate limiting table & RPC + cleanup

CREATE TABLE IF NOT EXISTS public.rate_limits (
  key text NOT NULL,
  window_start timestamptz NOT NULL,
  count integer NOT NULL DEFAULT 1,
  PRIMARY KEY (key, window_start)
);

ALTER TABLE public.rate_limits ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.rate_limits FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.rate_limits TO service_role;

CREATE OR REPLACE FUNCTION public.rate_limit_hit(
  p_key text,
  p_window_seconds integer,
  p_max integer
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_win_sec integer := greatest(1, coalesce(p_window_seconds, 60));
  v_max integer := greatest(1, coalesce(p_max, 1));
  v_key text := coalesce(nullif(trim(p_key), ''), 'unknown');
  v_epoch double precision := floor(extract(epoch FROM now()) / v_win_sec) * v_win_sec;
  v_window_start timestamptz := to_timestamp(v_epoch);
  v_count integer;
BEGIN
  INSERT INTO public.rate_limits (key, window_start, count)
  VALUES (v_key, v_window_start, 1)
  ON CONFLICT (key, window_start)
  DO UPDATE SET count = public.rate_limits.count + 1
  RETURNING count INTO v_count;

  RETURN v_count <= v_max;
END;
$$;

REVOKE ALL ON FUNCTION public.rate_limit_hit(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rate_limit_hit(text, integer, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.cleanup_rate_limits(p_older_than_minutes integer DEFAULT 120)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted integer := 0;
  v_mins integer := greatest(1, coalesce(p_older_than_minutes, 120));
BEGIN
  DELETE FROM public.rate_limits
  WHERE window_start < now() - make_interval(mins => v_mins);

  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_rate_limits(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_rate_limits(integer) TO service_role;

-- Schedule hourly cleanup via pg_cron when available; otherwise invoked by
-- scheduled edge maintenance (e.g., purge-proctor-media).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule(
      'xeio_cleanup_rate_limits',
      '15 * * * *',
      'SELECT public.cleanup_rate_limits(120);'
    );
  END IF;
EXCEPTION
  WHEN undefined_function OR insufficient_privilege OR invalid_schema_name THEN
    NULL;
END;
$$;
