-- ============================================================
-- 073 — SEC-1: client roles must not hold TRUNCATE / REFERENCES / TRIGGER
-- ============================================================
-- Supabase's public-schema default ACL grants every table privilege (arwdDxt)
-- to anon and authenticated. RLS never applies to TRUNCATE, so any path that
-- can issue SQL as one of those roles — a future RPC with dynamic SQL, a cron
-- job, an operator on a psql shell, or a leaked JWT — can erase a whole public
-- table in one statement past every policy and trigger. REFERENCES and TRIGGER
-- are DDL powers as well: TRIGGER lets a non-owner attach a trigger to a table.
--
-- This revokes all three on every existing public relation and removes them
-- from the default ACL of each role that owns one, so relations created by
-- later migrations start closed. Read access needed by RLS is untouched.
--
-- Down migration: down/073_revoke_table_ddl_privileges.sql

BEGIN;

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
            'REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLE public.%I '
            'FROM PUBLIC, anon, authenticated',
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
        SELECT DISTINCT
            c.relowner AS role_oid,
            pg_get_userbyid(c.relowner) AS role_name
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
    LOOP
        -- Default privileges can only be changed for a role the migrator is a
        -- member of. Later migrations run as the same role that owns these
        -- relations, so this is the path that matters; anything else is named
        -- loudly rather than silently skipped.
        BEGIN
            EXECUTE format(
                'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public '
                'REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLES '
                'FROM PUBLIC, anon, authenticated',
                v_owner.role_name
            );
        EXCEPTION WHEN insufficient_privilege THEN
            RAISE WARNING '073: cannot alter default privileges for role %',
                v_owner.role_name;
        END;
    END LOOP;
END;
$migration$;

-- Verification (DEVOPS-02): abort if a client role can still reach table DDL.
DO $$
BEGIN
    ASSERT NOT EXISTS (
        SELECT 1
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        CROSS JOIN (VALUES ('anon'), ('authenticated')) AS client_role(name)
        WHERE n.nspname = 'public'
          AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
          AND (
              has_table_privilege(client_role.name, c.oid, 'TRUNCATE')
              OR has_table_privilege(client_role.name, c.oid, 'REFERENCES')
              OR has_table_privilege(client_role.name, c.oid, 'TRIGGER')
          )
    ), '073: a client role still holds TRUNCATE/REFERENCES/TRIGGER on a public relation';

    ASSERT NOT EXISTS (
        SELECT 1
        FROM pg_default_acl d
        CROSS JOIN LATERAL aclexplode(d.defaclacl) AS a
        JOIN pg_roles grantee ON grantee.oid = a.grantee
        WHERE d.defaclobjtype = 'r'
          AND d.defaclnamespace = 'public'::REGNAMESPACE
          AND d.defaclrole IN (
              SELECT DISTINCT c.relowner
              FROM pg_class c
              JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE n.nspname = 'public'
                AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
          )
          AND grantee.rolname IN ('anon', 'authenticated')
          AND a.privilege_type IN ('TRUNCATE', 'REFERENCES', 'TRIGGER')
    ), '073: default privileges would re-grant table DDL to a client role';
END;
$$;

COMMIT;
