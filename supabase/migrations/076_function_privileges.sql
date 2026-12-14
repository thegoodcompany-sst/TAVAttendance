BEGIN;

REVOKE EXECUTE ON FUNCTION public.check_session_not_ended() FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.get_roster_for_date(date) FROM PUBLIC, anon;

COMMIT;
