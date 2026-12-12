BEGIN;
SET LOCAL plpgsql.check_asserts = on;
SET LOCAL app.suppress_audit = 'on';

CREATE FUNCTION pg_temp.local_id(n INTEGER) RETURNS UUID LANGUAGE SQL AS $$
    SELECT ('65000000-0000-0000-0000-' || lpad(n::TEXT, 12, '0'))::UUID
$$;

DO $$
DECLARE
    today_sg CONSTANT DATE := (now() AT TIME ZONE 'Asia/Singapore')::DATE;
    day_name CONSTANT TEXT := to_char(today_sg, 'FMDay');
    other_day CONSTANT TEXT := to_char(today_sg + 1, 'FMDay');
    admin_id UUID := gen_random_uuid();
    tutor_id UUID := gen_random_uuid();
    parent_id UUID := gen_random_uuid();
    student UUID := pg_temp.local_id(10);
    actor UUID;
    roster JSONB;
    slots JSONB;
    snapshot JSONB;
    sample JSONB;
    session_a UUID;
    session_b UUID := pg_temp.local_id(20);
    previous UUID := pg_temp.local_id(21);
    writes BIGINT;
BEGIN
    ASSERT NOT has_function_privilege('anon', 'public.prepare_kiosk_roster()', 'EXECUTE')
        AND NOT has_function_privilege('service_role', 'public.prepare_kiosk_roster()', 'EXECUTE');
    INSERT INTO auth.users (id, email, role, aud)
    SELECT id, id::TEXT || '@example.invalid', 'authenticated', 'authenticated'
    FROM unnest(ARRAY[admin_id, tutor_id, parent_id]) AS u(id);
    UPDATE profiles SET role = 'admin' WHERE id = admin_id;
    UPDATE profiles SET role = 'tutor' WHERE id = tutor_id;
    UPDATE feature_flags SET enabled = FALSE WHERE key = 'test_mode';

    INSERT INTO classes (id, name, schedule_day, schedule_time, recurrence_rule, is_active, is_study_space) VALUES
        (pg_temp.local_id(1), 'A class', other_day, '19:30', 'FREQ=WEEKLY;BYDAY=' || upper(left(day_name, 2)), TRUE, FALSE),
        (pg_temp.local_id(2), 'A class', lower(day_name), NULL, NULL, TRUE, FALSE),
        (pg_temp.local_id(3), 'Empty', NULL, NULL, NULL, TRUE, FALSE),
        (pg_temp.local_id(4), 'Off day', day_name, NULL, 'FREQ=WEEKLY;BYDAY=' || upper(left(other_day, 2)), TRUE, FALSE),
        (pg_temp.local_id(5), 'Study Space', NULL, NULL, NULL, TRUE, TRUE),
        (pg_temp.local_id(6), 'Retired', NULL, NULL, NULL, FALSE, FALSE),
        (pg_temp.local_id(7), 'Alternate', other_day, NULL, NULL, TRUE, FALSE),
        (pg_temp.local_id(8), 'Former cover', day_name, NULL, NULL, TRUE, FALSE);
    INSERT INTO class_tutor_assignments (class_id, tutor_id, assigned_from)
        VALUES (pg_temp.local_id(1), tutor_id, today_sg - 1);
    PERFORM set_config('app.retrospective_session_create', 'on', TRUE);
    INSERT INTO sessions (id, class_id, session_date, sub_tutor_id, started_at)
    VALUES (session_b, pg_temp.local_id(2), today_sg, tutor_id, now()),
           (previous, pg_temp.local_id(8), today_sg - 1, tutor_id, NULL);
    PERFORM set_config('app.retrospective_session_create', 'off', TRUE);

    INSERT INTO students (id, full_name, is_active)
    VALUES (student, 'A fixture', TRUE), (pg_temp.local_id(11), 'Inactive', FALSE);
    INSERT INTO parent_student_links (parent_id, student_id) VALUES (parent_id, student);
    INSERT INTO enrollments (student_id, class_id, enrolled_at)
    SELECT student, pg_temp.local_id(k), now() - interval '1 day'
    FROM unnest(ARRAY[1, 2, 4, 5, 6, 7, 8]) k;
    INSERT INTO enrollments (student_id, class_id) VALUES (pg_temp.local_id(11), pg_temp.local_id(1));
    INSERT INTO students (id, full_name)
    SELECT pg_temp.local_id(k), 'Same name' FROM generate_series(1001, 2001) k;
    INSERT INTO enrollments (student_id, class_id)
    SELECT pg_temp.local_id(k), pg_temp.local_id(1) FROM generate_series(1001, 2001) k;

    PERFORM set_config('TimeZone', CASE WHEN (now() AT TIME ZONE 'Asia/Singapore')::TIME < '20:00'
        THEN 'Etc/GMT+12' ELSE 'Pacific/Kiritimati' END, TRUE);
    ASSERT current_date <> today_sg;
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claim.role', 'authenticated', TRUE);
    FOREACH actor IN ARRAY ARRAY[parent_id, gen_random_uuid(), NULL] LOOP
        PERFORM set_config('request.jwt.claim.sub', coalesce(actor::TEXT, ''), TRUE);
        BEGIN
            PERFORM prepare_kiosk_roster();
            RAISE EXCEPTION 'unauthorized caller opened the kiosk';
        EXCEPTION WHEN insufficient_privilege THEN NULL;
        END;
    END LOOP;

    PERFORM set_config('request.jwt.claim.sub', tutor_id::TEXT, TRUE);
    roster := prepare_kiosk_roster();
    ASSERT (roster ->> 'session_date')::DATE = today_sg;
    slots := roster -> 'sessions';
    ASSERT jsonb_array_length(slots) = 2, 'expected owned and covered class only';
    session_a := (slots #>> '{0,id}')::UUID;
    ASSERT (slots #>> '{1,id}')::UUID = session_b AND (slots #>> '{1,started_at}')::TIMESTAMPTZ = now();
    ASSERT slots #>> '{0,schedule_time}' = '19:30:00';
    ASSERT slots #> '{1,ended_at}' = 'null'::JSONB;
    ASSERT jsonb_array_length(slots #> '{0,roster}') = 1002;
    ASSERT (slots #>> '{0,roster,1001,student_id}')::UUID = pg_temp.local_id(2001);
    ASSERT (slots #>> '{1,roster,0,student_id}')::UUID = student;

    PERFORM set_config('request.jwt.claim.sub', admin_id::TEXT, TRUE);
    ASSERT (SELECT count(*) = 0 FROM sessions WHERE session_date = today_sg
        AND class_id BETWEEN pg_temp.local_id(3) AND pg_temp.local_id(8));
    INSERT INTO attendance_records(session_id, student_id, status, late_reason, client_mutation_id)
    VALUES (session_b, student, 'late', 'Bus', gen_random_uuid()::TEXT);
    INSERT INTO dismissals(session_id, student_id, dismissed_at, dismissed_by)
    VALUES (session_b, student, now(), admin_id);
    PERFORM set_session_lifecycle(session_b, 'end');

    roster := prepare_kiosk_roster();
    SELECT jsonb_agg(slot ORDER BY ord) INTO slots
    FROM jsonb_array_elements(roster -> 'sessions') WITH ORDINALITY AS r(slot, ord)
    JOIN sessions s ON s.id = (slot ->> 'id')::UUID
    WHERE s.class_id BETWEEN pg_temp.local_id(1) AND pg_temp.local_id(8);
    ASSERT jsonb_array_length(slots) = 4 AND slots #> '{2,roster}' = '[]', 'empty class was not prepared';
    ASSERT (slots #>> '{0,id}')::UUID = session_a;
    ASSERT (slots #>> '{1,id}')::UUID = session_b;
    ASSERT slots #> '{0,ended_at}' = 'null'::JSONB AND (slots #>> '{1,ended_at}')::TIMESTAMPTZ = (SELECT ended_at FROM sessions WHERE id = session_b);
    sample := slots #> '{1,roster,0}';
    ASSERT sample = jsonb_build_object(
        'student_id', student, 'full_name', 'A fixture', 'status', 'late',
        'marked_at', (SELECT marked_at FROM attendance_records WHERE session_id = session_b),
        'late_reason', 'Bus', 'absence_informed', NULL, 'avatar_url', NULL,
        'dismissed_at', now()
    ), 'projection changed or leaked staff-only fields';

    SELECT sum(n_tup_ins + n_tup_upd + n_tup_del) INTO writes FROM pg_stat_xact_user_tables;
    snapshot := prepare_kiosk_roster();
    ASSERT snapshot = roster;
    ASSERT writes = (SELECT sum(n_tup_ins + n_tup_upd + n_tup_del) FROM pg_stat_xact_user_tables),
        'a refresh wrote data';

    PERFORM set_config('request.jwt.claim.sub', tutor_id::TEXT, TRUE);
    ASSERT prepare_kiosk_roster() #> '{sessions,1,roster,0,dismissed_at}' = 'null'::JSONB,
        'tutor saw private dismissal time';

    RESET ROLE;
    UPDATE feature_flags SET enabled = TRUE WHERE key = 'test_mode';
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claim.sub', admin_id::TEXT, TRUE);
    PERFORM prepare_kiosk_roster();
    ASSERT (SELECT array_agg(class_id ORDER BY class_id) FROM sessions WHERE session_date = today_sg
        AND class_id BETWEEN pg_temp.local_id(4) AND pg_temp.local_id(7))
        = ARRAY[pg_temp.local_id(4), pg_temp.local_id(7)], 'test mode must only bypass the day filter';
END
$$;
ROLLBACK;
\echo native_kiosk_test: all assertions passed
