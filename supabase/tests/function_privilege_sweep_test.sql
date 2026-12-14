BEGIN;
SET LOCAL plpgsql.check_asserts = on;

\ir ../../scripts/check-function-privileges.sql

DO $$
DECLARE
    guard CONSTANT REGPROCEDURE := 'public.check_session_not_ended()'::regprocedure;
    roster CONSTANT REGPROCEDURE := 'public.get_roster_for_date(date)'::regprocedure;
BEGIN
    ASSERT NOT has_function_privilege('authenticated', guard, 'EXECUTE')
       AND NOT has_function_privilege('service_role', guard, 'EXECUTE'),
        'Revoke EXECUTE on the trigger public.check_session_not_ended() from authenticated, service_role';
    ASSERT NOT has_function_privilege('anon', roster, 'EXECUTE'),
        'In a new numbered migration, REVOKE EXECUTE ON FUNCTION public.get_roster_for_date(date) FROM PUBLIC, anon';
    ASSERT has_function_privilege('authenticated', roster, 'EXECUTE')
       AND has_function_privilege('service_role', roster, 'EXECUTE'),
        'Restore EXECUTE on public.get_roster_for_date(date) for authenticated and service_role';
END;
$$;

ROLLBACK;
