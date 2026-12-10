-- Fix ambiguous "id" column reference in list_busy_days(uuid) where
-- RETURNS TABLE (id uuid, ...) shadows profiles.id.

CREATE OR REPLACE FUNCTION public.list_busy_days(p_user_id uuid DEFAULT NULL)
RETURNS TABLE (
  id uuid,
  user_id uuid,
  day date,
  reason text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me public.profiles%ROWTYPE;
  v_target uuid := coalesce(p_user_id, auth.uid());
BEGIN
  SELECT * INTO v_me
  FROM public.profiles AS p
  WHERE p.id = auth.uid() AND p.active = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  RETURN QUERY
  SELECT b.id, b.user_id, b.day, b.reason
  FROM public.user_busy_days b
  WHERE b.user_id = v_target
    AND (public.has_role('super_admin') OR b.institution_id = v_me.institution_id)
  ORDER BY b.day ASC;
END;
$$;
