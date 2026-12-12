BEGIN;

CREATE FUNCTION public.get_web_viewer()
RETURNS JSONB
LANGUAGE SQL
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
    SELECT jsonb_build_object(
        'id', p.id,
        'role', p.role,
        'full_name', p.full_name,
        'superadmin', public.is_superadmin(),
        'enabled_flags', ARRAY(
            SELECT f.key FROM public.feature_flags f WHERE f.enabled ORDER BY f.key
        )
    )
    FROM public.profiles p
    WHERE p.id = auth.uid();
$$;

REVOKE EXECUTE ON FUNCTION public.get_web_viewer() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_web_viewer() TO authenticated;

DO $$
DECLARE
    viewer CONSTANT REGPROCEDURE := 'public.get_web_viewer()'::REGPROCEDURE;
BEGIN
    ASSERT (SELECT NOT prosecdef AND provolatile = 's' FROM pg_proc WHERE oid = viewer);
    ASSERT has_function_privilege('authenticated', viewer, 'EXECUTE');
    ASSERT NOT has_function_privilege('anon', viewer, 'EXECUTE');
    ASSERT NOT has_function_privilege('service_role', viewer, 'EXECUTE');
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
