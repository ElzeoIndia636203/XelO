-- Revoke default PUBLIC/anon EXECUTE privileges on all public schema functions
-- added after migration 0096/0097, preserving authenticated & service_role grants.

DO $$
DECLARE
  r RECORD;
  v_auth_has boolean;
  v_sig text;
BEGIN
  FOR r IN
    SELECT p.oid, p.oid::regprocedure::text AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prokind IN ('f', 'p')
  LOOP
    v_sig := r.sig;
    v_auth_has := has_function_privilege('authenticated', r.oid, 'EXECUTE');

    IF v_auth_has THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', v_sig);
    END IF;
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_sig);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon', v_sig);
  END LOOP;
END;
$$;
