BEGIN;

CREATE FUNCTION public.get_staff_dashboard(p_date DATE)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
    test_mode BOOLEAN;
    show_notes BOOLEAN;
BEGIN
    IF public.is_admin() IS NOT TRUE THEN
        RAISE EXCEPTION 'not authorized' USING ERRCODE = '42501';
    END IF;
    IF p_date IS NULL OR NOT isfinite(p_date) THEN
        RAISE EXCEPTION 'invalid dashboard date' USING ERRCODE = '22023';
    END IF;
    test_mode := public.is_feature_enabled('test_mode');
    show_notes := COALESCE(public.is_feature_enabled('session_notes'), FALSE);

    RETURN (
        WITH tuition AS (
            SELECT s.id, s.class_id, s.session_date, s.ended_at, c.name, c.schedule_time,
                   CASE WHEN show_notes AND s.session_date = p_date THEN s.notes END AS notes
            FROM public.sessions s
            JOIN public.classes c ON c.id = s.class_id
            WHERE s.session_date BETWEEN p_date - 13 AND p_date
              AND (s.session_date = p_date OR test_mode OR EXTRACT(ISODOW FROM s.session_date) IN (1, 4))
              AND NOT c.is_study_space
        ), marks AS (
            -- Class and chart totals retain marks even after a student or class is archived.
            SELECT r.session_id, r.student_id, r.status, t.session_date
            FROM tuition t JOIN public.attendance_records r ON r.session_id = t.id
        ), enrolled AS (
            SELECT t.id AS session_id, e.student_id
            FROM tuition t
            JOIN public.enrollments e ON e.class_id = t.class_id AND e.is_active
            JOIN public.students st ON st.id = e.student_id AND st.is_active
            WHERE t.session_date = p_date
        ), roster AS (
            -- Match get_roster_for_date's winner without collecting names or timestamps.
            SELECT student_id, MAX(CASE status WHEN 'late' THEN 3 WHEN 'present' THEN 2
                                               WHEN 'absent' THEN 1 ELSE 0 END) AS priority
            FROM enrolled LEFT JOIN marks USING (session_id, student_id)
            GROUP BY student_id
        ), totals AS (
            SELECT session_id, session_date,
                   COUNT(*) FILTER (WHERE status = 'present') AS present,
                   COUNT(*) FILTER (WHERE status = 'late') AS late,
                   COUNT(*) FILTER (WHERE status = 'absent') AS absent
            FROM marks GROUP BY session_id, session_date
        ), schedule AS (
            SELECT t.*, COALESCE(n.total, 0) AS total, COALESCE(m.present, 0) AS present,
                   COALESCE(m.late, 0) AS late, COALESCE(m.absent, 0) AS absent
            FROM tuition t
            LEFT JOIN (SELECT session_id, COUNT(*) AS total FROM enrolled GROUP BY session_id) n
                   ON n.session_id = t.id
            LEFT JOIN totals m ON m.session_id = t.id
            WHERE t.session_date = p_date
        ), daily AS (
            SELECT p_date - i AS date, COALESCE(SUM(present), 0) AS present, COALESCE(SUM(late), 0) AS late
            FROM generate_series(0, 13) i
            LEFT JOIN totals ON session_date = p_date - i
            WHERE test_mode OR EXTRACT(ISODOW FROM p_date - i) IN (1, 4)
            GROUP BY i
        )
        SELECT jsonb_build_object(
            'showNotes', show_notes,
            'counts', jsonb_build_object(
                'totalExpected', COUNT(*),
                'presentCount', COUNT(*) FILTER (WHERE priority = 2),
                'lateCount', COUNT(*) FILTER (WHERE priority = 3),
                'absentCount', COUNT(*) FILTER (WHERE priority = 1),
                'notHereCount', COUNT(*) FILTER (WHERE priority = 0)
            ),
            'sessions', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                'sessionId', id, 'className', name, 'scheduleTime', COALESCE(schedule_time::TEXT, ''),
                'presentCount', present, 'lateCount', late, 'absentCount', absent,
                'notHereCount', GREATEST(0, total - present - late - absent),
                'totalEnrolled', total, 'closed', ended_at IS NOT NULL, 'notes', notes
            ) ORDER BY schedule_time, name, id) FROM schedule), '[]'),
            'history', (SELECT jsonb_agg(daily ORDER BY date) FROM daily)
        )
        FROM roster
    );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_staff_dashboard(DATE) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_staff_dashboard(DATE) TO authenticated;

DO $$
DECLARE
    dashboard CONSTANT REGPROCEDURE := 'public.get_staff_dashboard(date)'::REGPROCEDURE;
BEGIN
    ASSERT (SELECT NOT prosecdef AND provolatile = 's' FROM pg_proc WHERE oid = dashboard);
    ASSERT has_function_privilege('authenticated', dashboard, 'EXECUTE');
    ASSERT NOT has_function_privilege('anon', dashboard, 'EXECUTE');
    ASSERT NOT has_function_privilege('service_role', dashboard, 'EXECUTE');
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
