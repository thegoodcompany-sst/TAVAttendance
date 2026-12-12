BEGIN;
SET LOCAL plpgsql.check_asserts = on;
SET LOCAL plan_cache_mode = force_generic_plan;
ALTER TABLE public.attendance_records DISABLE TRIGGER trg_notify_parent;

DO $$
DECLARE
    staff UUID := gen_random_uuid();
    teacher UUID := gen_random_uuid();
    family UUID := gen_random_uuid();
    actor UUID;
    regular UUID := gen_random_uuid();
    retired UUID := gen_random_uuid();
    study UUID := gen_random_uuid();
    vacant UUID := gen_random_uuid();
    large UUID := gen_random_uuid();
    a UUID := gen_random_uuid();
    b UUID := gen_random_uuid();
    c UUID := gen_random_uuid();
    d UUID := gen_random_uuid();
    former UUID := gen_random_uuid();
    withdrawn UUID := gen_random_uuid();
    today CONSTANT DATE := '2100-01-07'; -- Thursday
    invalid DATE;
    result JSONB;
    expected CONSTANT JSONB := '{
        "showNotes":true,
        "counts":{"totalExpected":4,"presentCount":1,"lateCount":1,"absentCount":1,"notHereCount":1},
        "sessions":[
            {"sessionId":"73000000-0000-0000-0000-000000000001","className":"Regular","scheduleTime":"18:00:00",
             "presentCount":2,"lateCount":0,"absentCount":1,"notHereCount":1,"totalEnrolled":4,
             "closed":false,"notes":"Fixture"},
            {"sessionId":"73000000-0000-0000-0000-000000000002","className":"Archived","scheduleTime":"19:00:00",
             "presentCount":1,"lateCount":1,"absentCount":1,"notHereCount":0,"totalEnrolled":1,
             "closed":true,"notes":null},
            {"sessionId":"73000000-0000-0000-0000-000000000003","className":"Empty","scheduleTime":"",
             "presentCount":0,"lateCount":0,"absentCount":0,"notHereCount":0,"totalEnrolled":0,
             "closed":false,"notes":null}
        ],
        "history":[
            {"date":"2099-12-28","present":0,"late":0},
            {"date":"2099-12-31","present":1,"late":0},
            {"date":"2100-01-04","present":0,"late":1},
            {"date":"2100-01-07","present":3,"late":1}
        ]
    }';
BEGIN
    INSERT INTO auth.users(id, email, role, aud)
    SELECT id, id::TEXT || '@example.invalid', 'authenticated', 'authenticated'
    FROM unnest(ARRAY[staff, teacher, family]) AS u(id);
    UPDATE profiles SET role = 'admin' WHERE id = staff;
    UPDATE profiles SET role = 'tutor' WHERE id = teacher;
    UPDATE profiles SET role = 'parent' WHERE id = family;
    UPDATE feature_flags SET enabled = FALSE WHERE key = 'test_mode';
    UPDATE feature_flags SET enabled = TRUE WHERE key = 'session_notes';

    SET LOCAL app.suppress_audit = 'on';
    INSERT INTO classes(id, name, schedule_time, is_active, is_study_space) VALUES
        (regular, 'Regular', '18:00', TRUE, FALSE), (retired, 'Archived', '19:00', FALSE, FALSE),
        (study, 'Study', NULL, TRUE, TRUE), (vacant, 'Empty', NULL, TRUE, FALSE),
        (large, 'Large', NULL, TRUE, FALSE);
    INSERT INTO students(id, full_name, is_active) VALUES
        (a, 'Same', TRUE), (b, 'Same', TRUE), (c, 'Unmarked', TRUE), (d, 'On time', TRUE),
        (former, 'Former', FALSE), (withdrawn, 'Withdrawn', TRUE);
    INSERT INTO enrollments(class_id, student_id, is_active) VALUES
        (regular, a, TRUE), (regular, b, TRUE), (regular, c, TRUE), (regular, d, TRUE),
        (retired, a, TRUE), (retired, former, TRUE), (retired, withdrawn, FALSE), (study, c, TRUE);
    INSERT INTO sessions(id, class_id, session_date, notes) VALUES
        ('73000000-0000-0000-0000-000000000001', regular, today, 'Fixture'),
        ('73000000-0000-0000-0000-000000000002', retired, today, NULL),
        ('73000000-0000-0000-0000-000000000003', vacant, today, NULL);
    INSERT INTO sessions(class_id, session_date) VALUES
        (study, today), (retired, today - 7), (regular, today - 3), (regular, today - 13),
        (regular, today - 14), (large, today + 4);
    INSERT INTO attendance_records(session_id, student_id, status)
    SELECT s.id, m.student_id, m.status
    FROM (VALUES
        (regular, today, a, 'present'), (regular, today, b, 'absent'), (regular, today, d, 'present'),
        (retired, today, a, 'late'), (retired, today, former, 'present'), (retired, today, withdrawn, 'absent'),
        (study, today, c, 'late'), (retired, today - 7, former, 'present'), (regular, today - 3, a, 'late'),
        (regular, today - 13, a, 'present'), (regular, today - 14, a, 'late')
    ) AS m(class_id, day, student_id, status)
    JOIN sessions s ON s.class_id = m.class_id AND s.session_date = m.day;
    UPDATE sessions SET ended_at = NOW() WHERE class_id = retired AND session_date = today;

    WITH pupils AS (
        INSERT INTO students(full_name) SELECT 'Fixture ' || i FROM generate_series(1, 1001) i RETURNING id
    )
    INSERT INTO enrollments(class_id, student_id) SELECT large, id FROM pupils;
    SET LOCAL app.suppress_audit = 'off';

    SET LOCAL ROLE anon;
    BEGIN
        PERFORM public.get_staff_dashboard(today);
        RAISE EXCEPTION 'anonymous dashboard read';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    SET LOCAL ROLE service_role;
    BEGIN
        PERFORM public.get_staff_dashboard(today);
        RAISE EXCEPTION 'service role dashboard read';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claim.role', 'authenticated', TRUE);
    PERFORM set_config('request.jwt.claims', '{}', TRUE);
    FOREACH actor IN ARRAY ARRAY[staff, teacher, family, gen_random_uuid(), NULL, staff] LOOP
        PERFORM set_config('request.jwt.claim.sub', COALESCE(actor::TEXT, ''), TRUE);
        BEGIN
            result := public.get_staff_dashboard(today);
            ASSERT actor IS NOT DISTINCT FROM staff, 'non-admin dashboard read';
            ASSERT result = expected, 'unexpected counts, fields, order or history';
        EXCEPTION WHEN insufficient_privilege THEN
            ASSERT actor IS DISTINCT FROM staff, 'admin denied';
        END;
    END LOOP;

    FOREACH invalid IN ARRAY ARRAY[NULL::DATE, 'infinity', '-infinity'] LOOP
        BEGIN
            PERFORM public.get_staff_dashboard(invalid);
            RAISE EXCEPTION 'invalid dashboard date accepted';
        EXCEPTION WHEN invalid_parameter_value THEN NULL;
        END;
    END LOOP;

    result := public.get_staff_dashboard(today - 13);
    ASSERT jsonb_array_length(result->'sessions') = 1 AND result #>> '{history,3,date}' = '2099-12-24',
        'Friday classes must remain visible outside chart days';
    result := public.get_staff_dashboard(today + 4);
    ASSERT result #>> '{counts,totalExpected}' = '1001' AND result #>> '{sessions,0,notHereCount}' = '1001',
        'roster truncated at the API row cap';
    result := public.get_staff_dashboard(today - 30);
    ASSERT result->'sessions' = '[]' AND result #>> '{counts,totalExpected}' = '0'
        AND jsonb_array_length(result->'history') = 4, 'empty day lost zero counts';

    RESET ROLE;
    UPDATE feature_flags SET enabled = TRUE WHERE key = 'test_mode';
    SET LOCAL ROLE authenticated;
    result := public.get_staff_dashboard(today);
    ASSERT result - 'history' = expected - 'history' AND jsonb_array_length(result->'history') = 14
        AND result #> '{history,0}' = '{"date":"2099-12-25","present":1,"late":0}'
        AND result #> '{history,13}' = expected #> '{history,3}', 'test mode calendar changed';

    RESET ROLE;
    UPDATE feature_flags SET enabled = FALSE WHERE key = 'session_notes';
    SET LOCAL ROLE authenticated;
    result := public.get_staff_dashboard(today);
    ASSERT result->'showNotes' = 'false' AND result #> '{sessions,0,notes}' = 'null',
        'disabled notes disclosed';
END;
$$;

ROLLBACK;
\echo 'staff_dashboard_test: all assertions passed'
