-- Reverse 073_tutor_directory.sql: remove the shaped tutor directory RPC.
-- Clients must return to reading `profiles` first, which shows a tutor only
-- their own row (migration 004) — the pre-REL-2 behaviour.

BEGIN;

DROP FUNCTION IF EXISTS public.get_tutor_directory();

NOTIFY pgrst, 'reload schema';

COMMIT;
