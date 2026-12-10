-- 073_tutor_directory.sql
-- REL-2: the Substitute picker is filled from `profiles`, but the
-- "profiles: read own or admin" policy returns only the caller's own row, so a
-- tutor saw an empty (or self-only) teacher list. Reading peers through one
-- shaped, definer-owned projection keeps the PII boundary of 004/013 intact:
-- id and full_name only, tutors only, staff callers only.

BEGIN;

CREATE OR REPLACE FUNCTION public.get_tutor_directory()
RETURNS TABLE (id UUID, full_name TEXT)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_role TEXT;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'not authorized' USING ERRCODE = '42501';
    END IF;

    -- Read the caller's own role here rather than trusting the helper
    -- predicates: before 061 they yield NULL for a missing profile, and
    -- `IF NOT NULL` would skip the denial.
    SELECT p.role INTO v_role FROM public.profiles p WHERE p.id = auth.uid();
    IF v_role IS NULL OR v_role NOT IN ('admin', 'tutor') THEN
        RAISE EXCEPTION 'not authorized' USING ERRCODE = '42501';
    END IF;

    RETURN QUERY
    SELECT p.id, p.full_name
    FROM public.profiles p
    WHERE p.role = 'tutor'
    ORDER BY p.full_name;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_tutor_directory()
    FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_tutor_directory() TO authenticated;

-- Verification (DEVOPS-02): abort if this migration did not fully apply.
DO $$
DECLARE
    v_proc RECORD;
BEGIN
    SELECT p.prosecdef, p.provolatile, p.proconfig, pg_get_function_result(p.oid) AS result
    INTO v_proc
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'get_tutor_directory';

    ASSERT FOUND, 'get_tutor_directory missing';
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
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;
