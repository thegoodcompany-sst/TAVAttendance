BEGIN;

CREATE FUNCTION public.get_kiosk_roster()
RETURNS JSON
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF auth.uid() IS NULL OR public.is_admin() IS NOT TRUE THEN
        RAISE EXCEPTION 'not authorized' USING ERRCODE = '42501';
    END IF;

    RETURN (
        SELECT coalesce(json_agg(sessions ORDER BY session_id), '[]')
        FROM (
            SELECT s.id AS session_id, c.name AS class_name, s.ended_at,
                (SELECT coalesce(json_agg(students ORDER BY student_id), '[]')
                 FROM (
                     SELECT r.student_id, r.full_name, r.status, r.marked_at,
                            r.late_reason, r.absence_informed
                     FROM public.get_session_roster(s.id) r
                 ) students) AS roster
            FROM public.sessions s
            JOIN public.classes c ON c.id = s.class_id
            WHERE s.session_date = (NOW() AT TIME ZONE 'Asia/Singapore')::DATE
              AND c.is_active AND NOT c.is_study_space
        ) sessions
    );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_kiosk_roster() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_kiosk_roster() TO authenticated;

CREATE FUNCTION public.apply_kiosk_attendance(
    p_student_id UUID,
    p_sessions JSONB,
    p_action TEXT,
    p_absence_informed BOOLEAN DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_actor UUID := auth.uid();
    v_offline TEXT := current_setting('app.attendance_offline_sync', TRUE);
    v_clear TEXT := current_setting('app.attendance_clear', TRUE);
    v_now TIMESTAMPTZ := clock_timestamp();
    v_local TIMESTAMP := v_now AT TIME ZONE 'Asia/Singapore';
    v_item RECORD;
    v_session RECORD;
    v_mutations UUID[];
    v_mutation UUID;
    v_status TEXT;
    v_applied BOOLEAN;
    v_replay BOOLEAN;
BEGIN
    IF v_actor IS NULL OR public.is_admin() IS NOT TRUE THEN
        RAISE EXCEPTION 'not authorized' USING ERRCODE = '42501';
    END IF;
    IF p_student_id IS NULL OR p_action IS NULL
       OR p_action NOT IN ('sign_in', 'present', 'late', 'absent', 'clear')
       OR (p_action <> 'absent' AND p_absence_informed IS NOT NULL)
       OR jsonb_typeof(p_sessions) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'invalid kiosk attendance request' USING ERRCODE = '22023';
    END IF;
    IF jsonb_array_length(p_sessions) NOT BETWEEN 1 AND 100 OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_sessions) AS item
        WHERE jsonb_typeof(item->'session_id') IS DISTINCT FROM 'string'
           OR jsonb_typeof(item->'client_mutation_id') IS DISTINCT FROM 'string'
           OR NOT (item ? 'observed_marked_at')
           OR jsonb_typeof(item->'observed_marked_at') NOT IN ('null', 'string')
           OR (item->>'late_reason' IS NOT NULL AND (
               p_action <> 'late' OR jsonb_typeof(item->'late_reason') <> 'string'
           ))
    ) THEN
        RAISE EXCEPTION 'invalid kiosk session list' USING ERRCODE = '22023';
    END IF;

    BEGIN
        SELECT array_agg(r.client_mutation_id ORDER BY r.client_mutation_id)
        INTO v_mutations
        FROM jsonb_to_recordset(p_sessions) AS r(
            session_id UUID, observed_marked_at TIMESTAMPTZ, client_mutation_id UUID
        )
        HAVING count(DISTINCT r.session_id) = count(*)
           AND count(DISTINCT r.client_mutation_id) = count(*)
           AND bool_and(r.observed_marked_at IS NULL OR isfinite(r.observed_marked_at));
    EXCEPTION WHEN data_exception THEN
        RAISE EXCEPTION 'invalid kiosk session fields' USING ERRCODE = '22023';
    END;
    IF v_mutations IS NULL THEN
        RAISE EXCEPTION 'invalid or duplicate kiosk session or mutation' USING ERRCODE = '22023';
    END IF;

    -- The clear and replay helpers use transaction-local settings. Keep all
    -- writes online, then restore the caller's settings before returning.
    PERFORM set_config('app.attendance_offline_sync', 'off', TRUE);
    PERFORM set_config('app.attendance_clear', 'off', TRUE);

    -- Order mutation locks independently of session locks so crossed batches
    -- cannot acquire the same keys in opposite orders.
    FOREACH v_mutation IN ARRAY v_mutations LOOP
        PERFORM pg_advisory_xact_lock(hashtextextended(v_mutation::TEXT, 1));
    END LOOP;
    FOR v_item IN
        SELECT * FROM jsonb_to_recordset(p_sessions) AS r(
            session_id UUID, observed_marked_at TIMESTAMPTZ, client_mutation_id UUID, late_reason TEXT
        ) ORDER BY r.session_id
    LOOP
        SELECT s.ended_at, s.started_at, c.schedule_time INTO v_session
        FROM public.sessions s
        JOIN public.classes c ON c.id = s.class_id
        JOIN public.students st ON st.id = p_student_id
        WHERE s.id = v_item.session_id AND s.session_date = v_local::DATE
          AND c.is_active AND NOT c.is_study_space AND st.is_active
          AND public.student_is_enrolled_for_session(s.id, st.id)
        FOR SHARE OF s, st;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'ineligible kiosk session or student' USING ERRCODE = '23514';
        END IF;
        IF v_session.ended_at IS NOT NULL THEN
            RAISE EXCEPTION 'kiosk session has ended' USING ERRCODE = 'TA001';
        END IF;
        IF p_action IN ('clear', 'absent') AND EXISTS (
            SELECT FROM public.dismissals d
            WHERE d.session_id = v_item.session_id
              AND d.student_id = p_student_id AND d.dismissed_at IS NOT NULL
        ) THEN
            RAISE EXCEPTION 'undo dismissal before changing attendance' USING ERRCODE = 'TA003';
        END IF;

        IF p_action = 'clear' THEN
            v_applied := public.apply_attendance_clear(
                v_item.session_id, p_student_id, v_item.client_mutation_id::TEXT,
                TRUE, v_item.observed_marked_at
            );
            PERFORM set_config('app.attendance_clear', 'off', TRUE);
            PERFORM set_config('app.attendance_offline_sync', 'off', TRUE);
        ELSE
            -- Only the receipt lookup needs this capability. All writes use
            -- the normal online session guard and attendance triggers.
            PERFORM set_config('app.attendance_offline_sync', 'on', TRUE);
            v_replay := public.attendance_mutation_is_replay(
                v_item.client_mutation_id::TEXT, v_item.session_id, p_student_id
            );
            PERFORM set_config('app.attendance_offline_sync', 'off', TRUE);
            IF v_replay THEN CONTINUE; END IF;

            v_status := CASE
                WHEN p_action <> 'sign_in' THEN p_action
                WHEN v_now > v_session.started_at
                  OR v_local > date_trunc('minute', v_local::DATE + v_session.schedule_time)
                    THEN 'late'
                ELSE 'present'
            END;
            IF v_item.observed_marked_at IS NULL THEN
                INSERT INTO public.attendance_records (
                    session_id, student_id, status, absence_informed, late_reason, marked_by, client_mutation_id
                ) VALUES (
                    v_item.session_id, p_student_id, v_status, p_absence_informed, v_item.late_reason,
                    v_actor, v_item.client_mutation_id::TEXT
                )
                ON CONFLICT (session_id, student_id) DO NOTHING;
            ELSE
                UPDATE public.attendance_records
                SET status = v_status, absence_informed = p_absence_informed,
                    late_reason = coalesce(v_item.late_reason, late_reason),
                    marked_by = v_actor, client_mutation_id = v_item.client_mutation_id::TEXT
                WHERE session_id = v_item.session_id AND student_id = p_student_id
                  AND marked_at = v_item.observed_marked_at
                  AND (p_action <> 'sign_in' OR status = 'absent');
            END IF;
            v_applied := FOUND;
        END IF;
        IF NOT v_applied THEN
            RAISE EXCEPTION 'kiosk attendance changed' USING ERRCODE = 'TA002';
        END IF;
    END LOOP;

    PERFORM set_config('app.attendance_offline_sync', COALESCE(v_offline, 'off'), TRUE);
    PERFORM set_config('app.attendance_clear', COALESCE(v_clear, 'off'), TRUE);

    -- Replays report the current mark, including corrections since the tap.
    RETURN (
        SELECT jsonb_agg(jsonb_build_object(
            'session_id', r.session_id, 'status', a.status, 'marked_at', a.marked_at,
            'absence_informed', a.absence_informed, 'late_reason', a.late_reason
        ) ORDER BY r.session_id)
        FROM jsonb_to_recordset(p_sessions) AS r(session_id UUID)
        LEFT JOIN public.attendance_records a
          ON a.session_id = r.session_id AND a.student_id = p_student_id
    );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.apply_kiosk_attendance(UUID, JSONB, TEXT, BOOLEAN)
    FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.apply_kiosk_attendance(UUID, JSONB, TEXT, BOOLEAN)
    TO authenticated;

DO $$
DECLARE
    rpc REGPROCEDURE;
BEGIN
    FOREACH rpc IN ARRAY ARRAY[
        'public.get_kiosk_roster()'::REGPROCEDURE,
        'public.apply_kiosk_attendance(uuid,jsonb,text,boolean)'::REGPROCEDURE
    ] LOOP
        ASSERT NOT (SELECT prosecdef FROM pg_proc WHERE oid = rpc);
        ASSERT has_function_privilege('authenticated', rpc, 'EXECUTE');
        ASSERT NOT has_function_privilege('anon', rpc, 'EXECUTE');
        ASSERT NOT has_function_privilege('service_role', rpc, 'EXECUTE');
    END LOOP;
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
