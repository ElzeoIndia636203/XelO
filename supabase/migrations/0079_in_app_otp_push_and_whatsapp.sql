-- Built-in XeIO Authenticator (in-app 6-digit OTP & 1-tap approval),
-- Web Push subscriptions, and WhatsApp notification preferences.

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS phone text,
  ADD COLUMN IF NOT EXISTS whatsapp_opt_in boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS public.in_app_otps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid REFERENCES public.institutions(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  purpose text NOT NULL DEFAULT 'step_up',
  context_label text NOT NULL DEFAULT '',
  display_code text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'expired', 'locked')),
  attempts integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '2 minutes'),
  created_at timestamptz NOT NULL DEFAULT now(),
  verified_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_in_app_otps_user_pending
  ON public.in_app_otps(user_id, status, expires_at DESC);

ALTER TABLE public.in_app_otps ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS in_app_otps_own_read ON public.in_app_otps;
CREATE POLICY in_app_otps_own_read ON public.in_app_otps
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

GRANT SELECT ON public.in_app_otps TO authenticated;
GRANT ALL ON public.in_app_otps TO service_role;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (
       SELECT 1 FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime'
         AND schemaname = 'public'
         AND tablename = 'in_app_otps'
     ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.in_app_otps;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE,
  p256dh text NOT NULL,
  auth text NOT NULL,
  user_agent text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON public.push_subscriptions(user_id);

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS push_subscriptions_own_all ON public.push_subscriptions;
CREATE POLICY push_subscriptions_own_all ON public.push_subscriptions
  FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.push_subscriptions TO authenticated;
GRANT ALL ON public.push_subscriptions TO service_role;

CREATE OR REPLACE FUNCTION update_my_contact_preferences(
  p_phone text DEFAULT NULL,
  p_whatsapp_opt_in boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_clean text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  v_clean := nullif(regexp_replace(coalesce(p_phone, ''), '[^0-9+]', '', 'g'), '');

  UPDATE public.profiles
  SET phone = v_clean,
      whatsapp_opt_in = COALESCE(p_whatsapp_opt_in, false) AND (v_clean IS NOT NULL)
  WHERE id = v_uid;
END;
$$;

CREATE OR REPLACE FUNCTION request_in_app_otp(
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
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO v_prof FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  -- Expire any previous pending OTPs for the same user & purpose
  UPDATE public.in_app_otps
  SET status = 'expired'
  WHERE user_id = v_uid
    AND purpose = coalesce(nullif(trim(p_purpose), ''), 'step_up')
    AND status = 'pending';

  v_code := lpad((floor(random() * 1000000))::int::text, 6, '0');

  INSERT INTO public.in_app_otps (
    institution_id, user_id, purpose, context_label, display_code, expires_at
  ) VALUES (
    v_prof.institution_id,
    v_uid,
    coalesce(nullif(trim(p_purpose), ''), 'step_up'),
    coalesce(trim(p_context_label), ''),
    v_code,
    v_exp
  )
  RETURNING id INTO v_id;

  RETURN jsonb_build_object(
    'id', v_id,
    'expires_at', v_exp,
    'purpose', coalesce(nullif(trim(p_purpose), ''), 'step_up'),
    'context_label', coalesce(trim(p_context_label), '')
  );
END;
$$;

CREATE OR REPLACE FUNCTION list_my_pending_otps()
RETURNS SETOF public.in_app_otps
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT *
  FROM public.in_app_otps
  WHERE user_id = auth.uid()
    AND status = 'pending'
    AND expires_at > now()
  ORDER BY created_at DESC
  LIMIT 5;
$$;

CREATE OR REPLACE FUNCTION verify_in_app_otp(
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
BEGIN
  SELECT * INTO v_row FROM public.in_app_otps WHERE id = p_otp_id FOR UPDATE;
  IF NOT FOUND OR v_row.user_id <> auth.uid() THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF v_row.status = 'locked' THEN
    RAISE EXCEPTION 'otp_locked';
  END IF;

  IF v_row.status <> 'pending' THEN
    RAISE EXCEPTION 'otp_not_pending';
  END IF;

  IF v_row.expires_at <= now() THEN
    UPDATE public.in_app_otps SET status = 'expired' WHERE id = p_otp_id;
    RAISE EXCEPTION 'otp_expired';
  END IF;

  IF trim(coalesce(p_code, '')) <> v_row.display_code THEN
    UPDATE public.in_app_otps
    SET attempts = attempts + 1,
        status = CASE WHEN attempts + 1 >= 5 THEN 'locked' ELSE 'pending' END
    WHERE id = p_otp_id;

    IF v_row.attempts + 1 >= 5 THEN
      RAISE EXCEPTION 'otp_locked';
    END IF;
    RAISE EXCEPTION 'invalid_otp';
  END IF;

  UPDATE public.in_app_otps
  SET status = 'approved',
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

CREATE OR REPLACE FUNCTION approve_in_app_otp(p_otp_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.in_app_otps%ROWTYPE;
BEGIN
  SELECT * INTO v_row FROM public.in_app_otps WHERE id = p_otp_id FOR UPDATE;
  IF NOT FOUND OR v_row.user_id <> auth.uid() THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF v_row.status <> 'pending' THEN
    RAISE EXCEPTION 'otp_not_pending';
  END IF;

  IF v_row.expires_at <= now() THEN
    UPDATE public.in_app_otps SET status = 'expired' WHERE id = p_otp_id;
    RAISE EXCEPTION 'otp_expired';
  END IF;

  UPDATE public.in_app_otps
  SET status = 'approved',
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

GRANT EXECUTE ON FUNCTION update_my_contact_preferences(text, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION request_in_app_otp(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION list_my_pending_otps() TO authenticated;
GRANT EXECUTE ON FUNCTION verify_in_app_otp(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION approve_in_app_otp(uuid) TO authenticated;
