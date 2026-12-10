-- ============================================================
-- 073 — down migration (restores pre-073 state; see 073_revoke_table_ddl_privileges.sql)
-- ============================================================
-- WARNING: this restores Supabase's default ACL, which lets anon and
-- authenticated TRUNCATE public tables past RLS (finding SEC-1). It exists only
-- so 073 can be reversed in a controlled environment; re-apply 073 afterwards.

DO $migration$
DECLARE
    v_relation RECORD;
BEGIN
    FOR v_relation IN
        SELECT c.relname
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
        ORDER BY c.relname
    LOOP
        EXECUTE format(
            'GRANT TRUNCATE, REFERENCES, TRIGGER ON TABLE public.%I '
            'TO anon, authenticated',
            v_relation.relname
        );
    END LOOP;
END;
$migration$;

DO $migration$
DECLARE
    v_owner RECORD;
BEGIN
    FOR v_owner IN
        SELECT DISTINCT pg_get_userbyid(c.relowner) AS role_name
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
    LOOP
        BEGIN
            EXECUTE format(
                'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public '
                'GRANT TRUNCATE, REFERENCES, TRIGGER ON TABLES '
                'TO anon, authenticated',
                v_owner.role_name
            );
        EXCEPTION WHEN insufficient_privilege THEN
            RAISE WARNING '073 down: cannot alter default privileges for role %',
                v_owner.role_name;
        END;
    END LOOP;
END;
$migration$;
