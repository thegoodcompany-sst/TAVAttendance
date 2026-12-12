BEGIN;

-- The web board prepares sessions on demand. Native apps prepare them on
-- entry. App Intents also use this operation with a tutor's scope.
CREATE FUNCTION public.prepare_kiosk_classes()
RETURNS UUID[]
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
    today_sg CONSTANT DATE := (statement_timestamp() AT TIME ZONE 'Asia/Singapore')::DATE;
    weekday CONSTANT TEXT := (ARRAY['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY',
        'FRIDAY', 'SATURDAY', 'SUNDAY'])[extract(isodow FROM today_sg)::INTEGER];
    admin CONSTANT BOOLEAN := public.is_admin() IS TRUE;
    test_mode BOOLEAN;
    eligible UUID[];
    missing UUID;
BEGIN
    IF auth.uid() IS NULL OR (NOT admin AND public.is_tutor() IS NOT TRUE) THEN
        RAISE EXCEPTION 'not authorized' USING ERRCODE = '42501';
    END IF;
    test_mode := public.is_feature_enabled('test_mode');

    -- 059's schedule predicate is private to the optional NFC station. Keep
    -- tuition available when that migration is held.
    eligible := ARRAY(
        SELECT c.id
        FROM public.get_my_classes() c
        CROSS JOIN LATERAL (
            SELECT nullif(replace((regexp_match(upper(c.recurrence_rule),
                '(?:^|;)BYDAY=([^;]+)'))[1], ' ', ''), '') AS days
        ) rule
        WHERE c.can_operate_today_session AND c.is_active AND NOT c.is_study_space
          AND (test_mode OR CASE
              WHEN rule.days IS NOT NULL THEN left(weekday, 2) = ANY(string_to_array(rule.days, ','))
              ELSE coalesce(nullif(upper(btrim(c.schedule_day)), ''), weekday) = weekday
          END)
        ORDER BY c.id
    );

    -- Only prepare missing rows. get_or_create_today_session takes a write
    -- lock even when the session exists, which would stall concurrent marks.
    FOR missing IN
        SELECT id FROM unnest(eligible) AS c(id)
        WHERE NOT EXISTS (
            SELECT FROM public.sessions s WHERE s.class_id = c.id AND s.session_date = today_sg
        )
        ORDER BY c.id
    LOOP
        PERFORM public.get_or_create_today_session(missing);
    END LOOP;

    IF (clock_timestamp() AT TIME ZONE 'Asia/Singapore')::DATE <> today_sg THEN
        RAISE EXCEPTION 'kiosk date changed, try again' USING ERRCODE = '40001';
    END IF;
    RETURN eligible;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.prepare_kiosk_classes() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.prepare_kiosk_classes() TO authenticated;

CREATE FUNCTION public.prepare_kiosk_roster()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
    today_sg CONSTANT DATE := (statement_timestamp() AT TIME ZONE 'Asia/Singapore')::DATE;
    admin CONSTANT BOOLEAN := public.is_admin() IS TRUE;
    eligible CONSTANT UUID[] := public.prepare_kiosk_classes();
    result JSONB;
BEGIN
    -- The scalar response keeps a multi-class roster intact at PostgREST's
    -- row limit. Do not include staff notes or the identity of the dismisser.
    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id', s.id, 'schedule_time', c.schedule_time, 'started_at', s.started_at, 'ended_at', s.ended_at,
        'roster', (
            SELECT coalesce(jsonb_agg(row_data ORDER BY row_data.full_name, row_data.student_id), '[]')
            FROM (
                SELECT r.student_id, r.full_name, r.status, r.marked_at,
                       r.absence_informed, r.avatar_url, r.late_reason, d.dismissed_at
                FROM public.get_session_roster(s.id) r
                LEFT JOIN public.dismissals d ON admin AND d.session_id = s.id AND d.student_id = r.student_id
            ) row_data
        )
    ) ORDER BY c.name, c.id), '[]')
    INTO result
    FROM public.get_my_classes() c
    JOIN public.sessions s ON s.class_id = c.id AND s.session_date = today_sg
    WHERE c.id = ANY(eligible) AND c.can_operate_today_session AND c.is_active AND NOT c.is_study_space;

    IF jsonb_array_length(result) <> cardinality(eligible)
       OR (clock_timestamp() AT TIME ZONE 'Asia/Singapore')::DATE <> today_sg THEN
        RAISE EXCEPTION 'kiosk scope changed, reload the roster' USING ERRCODE = '40001';
    END IF;
    RETURN jsonb_build_object('session_date', today_sg, 'sessions', result);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.prepare_kiosk_roster() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.prepare_kiosk_roster() TO authenticated;

DO $$
DECLARE
    rpc REGPROCEDURE;
BEGIN
    FOREACH rpc IN ARRAY ARRAY[
        'public.prepare_kiosk_classes()'::REGPROCEDURE,
        'public.prepare_kiosk_roster()'::REGPROCEDURE
    ] LOOP
        ASSERT (SELECT NOT prosecdef AND provolatile = 'v' FROM pg_proc WHERE oid = rpc);
        ASSERT has_function_privilege('authenticated', rpc, 'EXECUTE');
        ASSERT NOT has_function_privilege('anon', rpc, 'EXECUTE');
        ASSERT NOT has_function_privilege('service_role', rpc, 'EXECUTE');
    END LOOP;
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
