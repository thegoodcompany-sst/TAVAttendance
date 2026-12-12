-- Direct catalog dependencies only. Check clients, dynamic SQL and quoted
-- function bodies separately. PostgreSQL need not record those callers.
BEGIN READ ONLY;
SET LOCAL plpgsql.check_asserts = on;

-- Views store the defining SELECT as a _RETURN rule. Include their input
-- tables too, so a view with no downstream callers still appears.
WITH downstream AS (
    SELECT COALESCE(f.oid::regprocedure::TEXT, c.oid::regclass::TEXT) AS source,
           CASE WHEN p.oid IS NOT NULL THEN 'policies on'
                WHEN r.rulename = '_RETURN' THEN 'view'
                ELSE consumer.type
           END AS kind,
           CASE WHEN p.oid IS NOT NULL THEN p.polrelid::regclass::TEXT
                WHEN r.rulename = '_RETURN' THEN r.ev_class::regclass::TEXT
                ELSE consumer.identity
           END AS target
    FROM pg_depend d
    LEFT JOIN pg_proc f ON d.refclassid = 'pg_proc'::regclass AND f.oid = d.refobjid
    LEFT JOIN pg_class c ON d.refclassid = 'pg_class'::regclass AND c.oid = d.refobjid
    LEFT JOIN pg_policy p ON d.classid = 'pg_policy'::regclass AND p.oid = d.objid
    LEFT JOIN pg_rewrite r ON d.classid = 'pg_rewrite'::regclass AND r.oid = d.objid
    CROSS JOIN LATERAL pg_identify_object(d.classid, d.objid, d.objsubid) consumer
    WHERE d.deptype = 'n' AND (
        f.pronamespace = 'public'::regnamespace
        OR (c.relnamespace = 'public'::regnamespace
            AND (c.relkind IN ('v', 'm') OR r.rulename = '_RETURN'))
    )
)
SELECT source || ' -> ' || kind || ' ' ||
       string_agg(DISTINCT target, ', ' ORDER BY target) AS direct_dependents
FROM downstream GROUP BY source, kind ORDER BY source, kind;

DO $$
BEGIN
    ASSERT EXISTS (
        SELECT FROM pg_rewrite r
        JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.objid = r.oid
        JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
        WHERE r.ev_class = 'public.attendance_summary'::regclass AND r.rulename = '_RETURN'
          AND d.refclassid = 'pg_class'::regclass AND d.deptype = 'n'
          AND a.attrelid = 'public.classes'::regclass AND a.attname = 'is_study_space'
    ), 'attendance_summary lost its dependency on classes.is_study_space';

    ASSERT EXISTS (
        SELECT FROM pg_trigger
        WHERE tgrelid = 'public.attendance_records'::regclass
          AND tgname = 'enforce_attendance_on_open_session'
          AND tgfoid = 'public.check_session_not_ended()'::regprocedure
          AND tgenabled IN ('O', 'A')
    ), 'attendance_records must run check_session_not_ended() on ordinary writes';
END;
$$;

ROLLBACK;
