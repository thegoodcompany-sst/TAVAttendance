-- Migration 073 regression: a tutor must see every peer in the teacher picker
-- without `profiles` RLS widening, and non-staff callers must stay denied.
-- Run: psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/tutor_directory_test.sql

BEGIN;
SET LOCAL plpgsql.check_asserts = on;

CREATE FUNCTION pg_temp.as_user(p_user UUID)
RETURNS VOID LANGUAGE SQL AS $$
    SELECT set_config('request.jwt.claim.sub', COALESCE(p_user::TEXT, ''), TRUE),
           set_config('request.jwt.claims', '{}', TRUE),
           set_config('request.jwt.claim.role', 'authenticated', TRUE);
$$;

CREATE FUNCTION pg_temp.expect_denied(p_sql TEXT)
RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
    EXECUTE p_sql;
    RAISE EXCEPTION 'expected authorization denial: %', p_sql;
EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'not authorized' THEN RAISE; END IF;
END;
$$;

-- A second tutor so "sees a peer" is distinguishable from "sees only itself".
INSERT INTO auth.users (
    id, email, encrypted_password, email_confirmed_at, role, aud,
    raw_user_meta_data, created_at, updated_at
) VALUES (
    '63000000-0000-0000-0000-000000000002', 'peer-tutor@local.tava.invalid',
    crypt('test', gen_salt('bf')), NOW(), 'authenticated', 'authenticated',
    '{"full_name": "Alicia Peer", "role": "tutor"}', NOW(), NOW()
);
UPDATE profiles SET role = 'tutor'
WHERE id = '63000000-0000-0000-0000-000000000002';

-- Shape and privileges: definer-owned, pinned search_path, id + full_name only.
DO $$
DECLARE
    v_proc RECORD;
BEGIN
    SELECT p.prosecdef, p.provolatile, p.proconfig,
           pg_get_function_result(p.oid) AS result
    INTO STRICT v_proc
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'get_tutor_directory';

    ASSERT v_proc.prosecdef, 'get_tutor_directory must be SECURITY DEFINER';
    ASSERT v_proc.provolatile = 's', 'get_tutor_directory must be STABLE';
    ASSERT 'search_path=public, pg_temp' = ANY (v_proc.proconfig),
           'get_tutor_directory must pin search_path';
    ASSERT v_proc.result = 'TABLE(id uuid, full_name text)',
           'get_tutor_directory must expose only id and full_name';
    ASSERT NOT has_function_privilege('anon', 'public.get_tutor_directory()', 'EXECUTE'),
           'anon must not execute get_tutor_directory';
    ASSERT NOT has_function_privilege('service_role', 'public.get_tutor_directory()', 'EXECUTE'),
           'service_role must not execute get_tutor_directory';
    ASSERT has_function_privilege('authenticated', 'public.get_tutor_directory()', 'EXECUTE'),
           'authenticated must execute get_tutor_directory';
END;
$$;

-- Tutor caller: the directory matches every tutor row, including the caller and
-- any peer, and excludes non-staff roles.
SELECT pg_temp.as_user('00000000-0000-0000-0000-000000000002');

DO $$
DECLARE
    v_expected_names TEXT[];
    v_expected_ids UUID[];
    v_directory_names TEXT[];
    v_directory_ids UUID[];
BEGIN
    SELECT array_agg(full_name ORDER BY full_name), array_agg(id ORDER BY full_name)
    INTO v_expected_names, v_expected_ids
    FROM public.profiles
    WHERE role = 'tutor';

    ASSERT array_length(v_expected_names, 1) >= 2,
           'test fixture needs at least two tutors';

    EXECUTE 'SET LOCAL ROLE authenticated';
    SELECT array_agg(full_name ORDER BY full_name), array_agg(id ORDER BY full_name)
    INTO v_directory_names, v_directory_ids
    FROM public.get_tutor_directory();
    EXECUTE 'RESET ROLE';

    ASSERT v_directory_names IS NOT NULL, 'a tutor must see teachers, not an empty list';
    ASSERT v_directory_names = v_expected_names,
           'the directory must list every tutor by name';
    ASSERT v_directory_ids = v_expected_ids,
           'the directory must list exactly the tutor ids';
    ASSERT 'Alicia Peer' = ANY (v_directory_names),
           'a tutor must see a peer tutor, not only themselves';
END;
$$;

-- Parent: authenticated but not staff.
SELECT pg_temp.as_user('00000000-0000-0000-0000-000000000003');
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect_denied($q$SELECT * FROM get_tutor_directory()$q$);
RESET ROLE;

-- No auth identity at all.
SELECT pg_temp.as_user(NULL);
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect_denied($q$SELECT * FROM get_tutor_directory()$q$);
RESET ROLE;

\echo 'tutor_directory_test: all assertions passed'
ROLLBACK;
