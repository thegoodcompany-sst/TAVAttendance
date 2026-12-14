DO $$
DECLARE
    -- Exceptions require a reviewed, schema-qualified signature and a reason per entry.
    anonymous_definers CONSTANT REGPROCEDURE[] := ARRAY[]::REGPROCEDURE[];
    fixes TEXT;
BEGIN
    SELECT string_agg(format('REVOKE EXECUTE ON FUNCTION public.%I(%s) FROM PUBLIC, anon;',
                             p.proname, oidvectortypes(p.proargtypes)), E'\n' ORDER BY p.oid::regprocedure::text)
    INTO fixes
    FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f' AND p.prosecdef
      AND p.oid <> ALL (anonymous_definers)
      -- Effective privileges include PUBLIC (even with a null ACL) and inherited grants.
      AND has_function_privilege('anon', p.oid, 'EXECUTE');

    ASSERT fixes IS NULL, 'Anonymous SECURITY DEFINER access. Add a new numbered migration with:' || E'\n' || fixes;
END;
$$;
