-- SEC-1: TRUNCATE is checked before RLS and REFERENCES/TRIGGER are DDL powers,
-- so client roles must not hold them on any public relation, now or in future.
BEGIN;
SET LOCAL plpgsql.check_asserts = on;

DO $$
DECLARE
    v_violation RECORD;
BEGIN
    FOR v_violation IN
        SELECT c.relname, client_role.name AS role_name, p.privilege
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        CROSS JOIN (VALUES ('anon'), ('authenticated')) AS client_role(name)
        CROSS JOIN (VALUES ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) AS p(privilege)
        WHERE n.nspname = 'public'
          AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
          AND has_table_privilege(client_role.name, c.oid, p.privilege)
        ORDER BY 1, 2, 3
    LOOP
        RAISE EXCEPTION 'SEC-1: % holds % on public.%',
            v_violation.role_name, v_violation.privilege, v_violation.relname;
    END LOOP;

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
    ), 'SEC-1: default privileges would re-grant table DDL to a client role';
END;
$$;

SET LOCAL ROLE authenticated;
DO $$
BEGIN
    BEGIN
        TRUNCATE public.awards;
        RAISE EXCEPTION 'SEC-1: authenticated could TRUNCATE public.awards';
    EXCEPTION WHEN insufficient_privilege THEN
        NULL;
    END;
END;
$$;
RESET ROLE;

SET LOCAL ROLE anon;
DO $$
BEGIN
    BEGIN
        TRUNCATE public.awards;
        RAISE EXCEPTION 'SEC-1: anon could TRUNCATE public.awards';
    EXCEPTION WHEN insufficient_privilege THEN
        NULL;
    END;
END;
$$;
RESET ROLE;

CREATE TABLE public.sec1_future_probe (id INTEGER);
DO $$
BEGIN
    ASSERT NOT has_table_privilege('anon', 'public.sec1_future_probe', 'TRUNCATE')
       AND NOT has_table_privilege('authenticated', 'public.sec1_future_probe', 'TRUNCATE')
       AND NOT has_table_privilege('anon', 'public.sec1_future_probe', 'REFERENCES')
       AND NOT has_table_privilege('authenticated', 'public.sec1_future_probe', 'REFERENCES')
       AND NOT has_table_privilege('anon', 'public.sec1_future_probe', 'TRIGGER')
       AND NOT has_table_privilege('authenticated', 'public.sec1_future_probe', 'TRIGGER'),
        'SEC-1: a new public table inherits table DDL privileges';
END;
$$;
DROP TABLE public.sec1_future_probe;

DO $$
BEGIN
    ASSERT has_table_privilege('service_role', 'public.awards', 'TRUNCATE'),
        'SEC-1: service_role lost its trusted table privileges';
END;
$$;

ROLLBACK;
