BEGIN;

CREATE FUNCTION public.get_attendance_trends(p_today DATE, p_weeks INTEGER, p_monthly BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
    current_month DATE;
    previous_month DATE;
    first_week DATE;
    test_mode BOOLEAN;
BEGIN
    IF public.is_admin() IS NOT TRUE THEN
        RAISE EXCEPTION 'not authorized' USING ERRCODE = '42501';
    END IF;
    IF p_today IS NULL OR NOT isfinite(p_today) OR p_monthly IS NULL
       OR p_weeks IS NULL OR p_weeks NOT BETWEEN 0 AND 104 THEN
        RAISE EXCEPTION 'invalid attendance trend parameters' USING ERRCODE = '22023';
    END IF;
    IF NOT p_monthly AND p_weeks = 0 THEN
        RETURN '{"monthly":[],"weekly":[]}'::JSONB;
    END IF;

    IF p_monthly THEN
        current_month := date_trunc('month', p_today::TIMESTAMP)::DATE;
        previous_month := (current_month - INTERVAL '1 month')::DATE;
    END IF;
    IF p_weeks > 0 THEN
        first_week := date_trunc('week', p_today::TIMESTAMP)::DATE - 7 * (p_weeks - 1);
    END IF;
    test_mode := public.is_feature_enabled('test_mode');

    RETURN (
        -- LEAST ignores disabled (NULL) bounds. NULL keys omit marks outside each report.
        WITH marks AS (
            SELECT CASE WHEN s.session_date >= previous_month THEN st.id END AS student_id,
                   CASE WHEN s.session_date >= previous_month THEN st.full_name END AS student_name,
                   CASE WHEN s.session_date >= first_week
                        THEN date_trunc('week', s.session_date::TIMESTAMP)::DATE END AS week_start,
                   s.session_date >= current_month AS is_current,
                   r.status IN ('present', 'late') AS attended
            FROM public.sessions s
            JOIN public.classes c ON c.id = s.class_id
            JOIN public.attendance_records r ON r.session_id = s.id
            JOIN public.students st ON st.id = r.student_id
            WHERE s.session_date BETWEEN LEAST(previous_month, first_week) AND p_today
              AND (test_mode OR EXTRACT(ISODOW FROM s.session_date) IN (1, 4))
              AND c.is_active AND NOT c.is_study_space AND st.is_active
        ), counts AS (
            SELECT student_id, student_name, week_start,
                   COUNT(*) FILTER (WHERE is_current) AS current_total,
                   COUNT(*) FILTER (WHERE is_current AND attended) AS current_attended,
                   COUNT(*) FILTER (WHERE NOT is_current) AS previous_total,
                   COUNT(*) FILTER (WHERE NOT is_current AND attended) AS previous_attended,
                   COUNT(*) AS total,
                   COUNT(*) FILTER (WHERE attended) AS attended
            FROM marks
            GROUP BY GROUPING SETS ((student_id, student_name), (week_start))
        )
        SELECT jsonb_build_object(
            'monthly', COALESCE(jsonb_agg(jsonb_build_object(
                'student_id', student_id, 'student_name', student_name,
                'current_total', current_total, 'current_attended', current_attended,
                'previous_total', previous_total, 'previous_attended', previous_attended
            ) ORDER BY student_id) FILTER (
                WHERE student_id IS NOT NULL AND current_total > 0 AND previous_total > 0
            ), '[]'),
            'weekly', COALESCE(jsonb_agg(jsonb_build_object(
                'week_start', week_start, 'total', total, 'attended', attended
            ) ORDER BY week_start) FILTER (WHERE week_start IS NOT NULL), '[]')
        )
        FROM counts
    );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_attendance_trends(DATE, INTEGER, BOOLEAN) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_attendance_trends(DATE, INTEGER, BOOLEAN) TO authenticated;

DO $$
DECLARE
    trends CONSTANT REGPROCEDURE := 'public.get_attendance_trends(date,integer,boolean)'::REGPROCEDURE;
BEGIN
    ASSERT (SELECT NOT prosecdef AND provolatile = 's' FROM pg_proc WHERE oid = trends);
    ASSERT has_function_privilege('authenticated', trends, 'EXECUTE');
    ASSERT NOT has_function_privilege('anon', trends, 'EXECUTE');
    ASSERT NOT has_function_privilege('service_role', trends, 'EXECUTE');
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
