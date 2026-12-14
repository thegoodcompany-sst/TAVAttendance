BEGIN;

-- These are the clean-replay grants. On an existing installation restore the saved ACLs instead.
GRANT EXECUTE ON FUNCTION public.check_session_not_ended() TO PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_roster_for_date(date) TO PUBLIC, anon;

COMMIT;
