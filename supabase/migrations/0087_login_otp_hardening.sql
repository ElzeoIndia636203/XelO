-- Phase 2: Login OTP & In-App Authenticator hardening
-- 1. Hash OTP codes (Option A: store code_hash; clear display_code on consume/expiry/WhatsApp)
-- 2. Atomic attempt counter + atomic consume under FOR UPDATE
-- 3. Number-matching approval code (approval_match_code) + request_ip tracking
-- 4. Atomic per-IP rate limit table + RPC

ALTER TABLE public.in_app_otps
  ADD COLUMN IF NOT EXISTS code_hash text,
  ADD COLUMN IF NOT EXISTS approval_match_code text,
  ADD COLUMN IF NOT EXISTS request_ip text,
  ADD COLUMN IF NOT EXISTS consumed_at timestamptz;

ALTER TABLE public.in_app_otps
  ALTER COLUMN display_code SET DEFAULT '';

CREATE TABLE IF NOT EXISTS public.otp_ip_rate_limits (
  ip text NOT NULL,
  window_bucket bigint NOT NULL,
  hits integer NOT NULL DEFAULT 1,
  PRIMARY KEY (ip, window_bucket)
);

ALTER TABLE public.otp_ip_rate_limits ENABLE ROW LEVEL SECURITY;
GRANT ALL ON public.otp_ip_rate_limits TO service_role;

CREATE OR REPLACE FUNCTION public.hash_otp_code(p_code text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT encode(sha256(convert_to(trim(coalesce(p_code, '')), 'UTF8')), 'hex');
$$;

REVOKE ALL ON FUNCTION public.hash_otp_code(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hash_otp_code(text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.check_otp_ip_rate_limit(
  p_ip text,
  p_limit integer DEFAULT 10,
  p_window_seconds integer DEFAULT 120
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ip text := coalesce(nullif(trim(p_ip), ''), 'unknown');
  v_bucket bigint := floor(extract(epoch FROM now()) / greatest(1, p_window_seconds))::bigint;
  v_hits integer;
BEGIN
  INSERT INTO public.otp_ip_rate_limits (ip, window_bucket, hits)
  VALUES (v_ip, v_bucket, 1)
  ON CONFLICT (ip, window_bucket)
  DO UPDATE SET hits = public.otp_ip_rate_limits.hits + 1
  RETURNING hits INTO v_hits;

  -- Opportunistic cleanup of old buckets
  DELETE FROM public.otp_ip_rate_limits WHERE window_bucket < v_bucket - 5;

  RETURN v_hits <= greatest(1, p_limit);
END;
$$;

REVOKE ALL ON FUNCTION public.check_otp_ip_rate_limit(text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_otp_ip_rate_limit(text, integer, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.request_in_app_otp(
  p_purpose text DEFAULT 'step_up',
  p_context_label text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_prof public.profiles%ROWTYPE;
  v_code text;
  v_id uuid;
  v_exp timestamptz := now() + interval '2 minutes';
  v_purpose text := coalesce(nullif(trim(p_purpose), ''), 'step_up');
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO v_prof FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  UPDATE public.in_app_otps
  SET status = 'expired',
      display_code = ''
  WHERE user_id = v_uid
    AND purpose = v_purpose
    AND status = 'pending';

  v_code := lpad((floor(random() * 1000000))::int::text, 6, '0');

  INSERT INTO public.in_app_otps (
    institution_id, user_id, purpose, context_label, display_code, code_hash, expires_at
  ) VALUES (
    v_prof.institution_id,
    v_uid,
    v_purpose,
    coalesce(trim(p_context_label), ''),
    v_code,
    public.hash_otp_code(v_code),
    v_exp
  )
  RETURNING id INTO v_id;

  RETURN jsonb_build_object(
    'id', v_id,
    'expires_at', v_exp,
    'purpose', v_purpose,
    'context_label', coalesce(trim(p_context_label), '')
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.verify_in_app_otp(
  p_otp_id uuid,
  p_code text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.in_app_otps%ROWTYPE;
  v_next_attempts integer;
BEGIN
  SELECT * INTO v_row FROM public.in_app_otps WHERE id = p_otp_id FOR UPDATE;
  IF NOT FOUND OR v_row.user_id <> auth.uid() THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF v_row.status = 'locked' THEN
    RAISE EXCEPTION 'otp_locked';
  END IF;

  IF v_row.status <> 'pending' OR v_row.consumed_at IS NOT NULL THEN
    RAISE EXCEPTION 'otp_not_pending';
  END IF;

  IF v_row.expires_at <= now() THEN
    UPDATE public.in_app_otps
    SET status = 'expired', display_code = ''
    WHERE id = p_otp_id;
    RAISE EXCEPTION 'otp_expired';
  END IF;

  IF public.hash_otp_code(p_code) <> coalesce(v_row.code_hash, public.hash_otp_code(v_row.display_code)) THEN
    UPDATE public.in_app_otps
    SET attempts = attempts + 1,
        status = CASE WHEN attempts + 1 >= 5 THEN 'locked' ELSE 'pending' END,
        display_code = CASE WHEN attempts + 1 >= 5 THEN '' ELSE display_code END
    WHERE id = p_otp_id
    RETURNING attempts INTO v_next_attempts;

    IF v_next_attempts >= 5 THEN
      RAISE EXCEPTION 'otp_locked';
    END IF;
    RAISE EXCEPTION 'invalid_otp';
  END IF;

  UPDATE public.in_app_otps
  SET status = 'approved',
      display_code = '',
      consumed_at = now(),
      verified_at = now()
  WHERE id = p_otp_id;

  PERFORM public.audit(
    'verify_in_app_otp',
    'in_app_otp',
    p_otp_id::text,
    jsonb_build_object('purpose', v_row.purpose),
    v_row.institution_id
  );

  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_in_app_otp(
  p_otp_id uuid,
  p_match_code text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.in_app_otps%ROWTYPE;
  v_next_attempts integer;
BEGIN
  SELECT * INTO v_row FROM public.in_app_otps WHERE id = p_otp_id FOR UPDATE;
  IF NOT FOUND OR v_row.user_id <> auth.uid() THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF v_row.status = 'locked' THEN
    RAISE EXCEPTION 'otp_locked';
  END IF;

  IF v_row.status <> 'pending' OR v_row.consumed_at IS NOT NULL THEN
    RAISE EXCEPTION 'otp_not_pending';
  END IF;

  IF v_row.expires_at <= now() THEN
    UPDATE public.in_app_otps
    SET status = 'expired', display_code = ''
    WHERE id = p_otp_id;
    RAISE EXCEPTION 'otp_expired';
  END IF;

  IF coalesce(v_row.approval_match_code, '') <> '' THEN
    IF trim(coalesce(p_match_code, '')) <> v_row.approval_match_code THEN
      UPDATE public.in_app_otps
      SET attempts = attempts + 1,
          status = CASE WHEN attempts + 1 >= 5 THEN 'locked' ELSE 'pending' END,
          display_code = CASE WHEN attempts + 1 >= 5 THEN '' ELSE display_code END
      WHERE id = p_otp_id
      RETURNING attempts INTO v_next_attempts;

      IF v_next_attempts >= 5 THEN
        RAISE EXCEPTION 'otp_locked';
      END IF;
      RAISE EXCEPTION 'invalid_match_code';
    END IF;
  END IF;

  UPDATE public.in_app_otps
  SET status = 'approved',
      display_code = '',
      verified_at = now()
  WHERE id = p_otp_id;

  PERFORM public.audit(
    'approve_in_app_otp',
    'in_app_otp',
    p_otp_id::text,
    jsonb_build_object('purpose', v_row.purpose),
    v_row.institution_id
  );

  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.login_otp_verify_and_consume(
  p_otp_id uuid,
  p_user_id uuid,
  p_code text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.in_app_otps%ROWTYPE;
  v_next_attempts integer;
  v_next_status text;
BEGIN
  SELECT * INTO v_row
  FROM public.in_app_otps
  WHERE id = p_otp_id
    AND user_id = p_user_id
    AND purpose = 'login_verify'
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'otp_not_pending', 'http_status', 400);
  END IF;

  IF v_row.status = 'locked' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'otp_locked', 'http_status', 403);
  END IF;

  IF v_row.consumed_at IS NOT NULL OR v_row.status NOT IN ('pending', 'approved') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'otp_not_pending', 'http_status', 400);
  END IF;

  IF v_row.expires_at <= now() THEN
    UPDATE public.in_app_otps
    SET status = 'expired', display_code = ''
    WHERE id = p_otp_id;
    RETURN jsonb_build_object('ok', false, 'error', 'otp_expired', 'http_status', 400);
  END IF;

  IF v_row.status = 'pending' THEN
    IF public.hash_otp_code(p_code) <> coalesce(v_row.code_hash, public.hash_otp_code(v_row.display_code)) THEN
      UPDATE public.in_app_otps
      SET attempts = attempts + 1,
          status = CASE WHEN attempts + 1 >= 5 THEN 'locked' ELSE 'pending' END,
          display_code = CASE WHEN attempts + 1 >= 5 THEN '' ELSE display_code END
      WHERE id = p_otp_id
      RETURNING attempts, status INTO v_next_attempts, v_next_status;

      IF v_next_status = 'locked' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'otp_locked', 'http_status', 403);
      END IF;
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_otp', 'http_status', 400);
    END IF;
  END IF;

  UPDATE public.in_app_otps
  SET status = 'expired',
      display_code = '',
      consumed_at = now(),
      verified_at = coalesce(verified_at, now())
  WHERE id = p_otp_id;

  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.login_otp_poll_and_consume(
  p_otp_id uuid,
  p_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.in_app_otps%ROWTYPE;
BEGIN
  SELECT * INTO v_row
  FROM public.in_app_otps
  WHERE id = p_otp_id
    AND user_id = p_user_id
    AND purpose = 'login_verify'
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'otp_not_pending', 'http_status', 400);
  END IF;

  IF v_row.status = 'locked' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'otp_locked', 'http_status', 403);
  END IF;

  IF v_row.consumed_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'otp_not_pending', 'http_status', 400);
  END IF;

  IF v_row.expires_at <= now() THEN
    UPDATE public.in_app_otps
    SET status = 'expired', display_code = ''
    WHERE id = p_otp_id;
    RETURN jsonb_build_object('ok', false, 'error', 'otp_expired', 'http_status', 400);
  END IF;

  IF v_row.status <> 'approved' THEN
    RETURN jsonb_build_object('ok', false, 'pending', true, 'status', v_row.status);
  END IF;

  UPDATE public.in_app_otps
  SET status = 'expired',
      display_code = '',
      consumed_at = now()
  WHERE id = p_otp_id;

  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.approve_in_app_otp(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.approve_in_app_otp(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.approve_in_app_otp(uuid, text) TO authenticated;
REVOKE ALL ON FUNCTION public.login_otp_verify_and_consume(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.login_otp_verify_and_consume(uuid, uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.login_otp_poll_and_consume(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.login_otp_poll_and_consume(uuid, uuid) TO service_role;
