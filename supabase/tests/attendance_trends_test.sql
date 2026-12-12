BEGIN;
SET LOCAL plpgsql.check_asserts = on;
SET LOCAL plan_cache_mode = force_generic_plan;

DO $$
DECLARE
    staff UUID := gen_random_uuid();
    teacher UUID := gen_random_uuid();
    family UUID := gen_random_uuid();
    actor UUID;
    regular UUID := gen_random_uuid();
    retired UUID := gen_random_uuid();
    study UUID := gen_random_uuid();
    first_id CONSTANT UUID := '71000000-0000-0000-0000-000000000001';
    second_id CONSTANT UUID := '71000000-0000-0000-0000-000000000002';
    former UUID := gen_random_uuid();
    joined UUID := gen_random_uuid();
    left_early UUID := gen_random_uuid();
    today CONSTANT DATE := '2100-01-07'; -- Thursday
    invalid RECORD;
    empty_result CONSTANT JSONB := '{"monthly":[],"weekly":[]}';
    expected CONSTANT JSONB := '{
        "monthly":[
            {"student_id":"71000000-0000-0000-0000-000000000001","student_name":"Z fixture",
             "current_total":2,"current_attended":1,"previous_total":3,"previous_attended":2},
            {"student_id":"71000000-0000-0000-0000-000000000002","student_name":"A fixture",
             "current_total":1,"current_attended":1,"previous_total":1,"previous_attended":0}
        ],
        "weekly":[
            {"week_start":"2099-12-28","total":4,"attended":2},
            {"week_start":"2100-01-04","total":4,"attended":2}
        ]
    }';
    result JSONB;
BEGIN
    INSERT INTO auth.users(id, email, role, aud)
    SELECT id, id::TEXT || '@example.invalid', 'authenticated', 'authenticated'
    FROM unnest(ARRAY[staff, teacher, family]) AS u(id);
    UPDATE profiles SET role = 'admin' WHERE id = staff;
    UPDATE profiles SET role = 'tutor' WHERE id = teacher;
    UPDATE profiles SET role = 'parent' WHERE id = family;
    UPDATE feature_flags SET enabled = FALSE WHERE key = 'test_mode';

    -- Synthetic future dates keep the fixture independent of existing sessions.
    SET LOCAL app.suppress_audit = 'on';
    INSERT INTO classes(id, name, is_active, is_study_space) VALUES
        (regular, 'Tuition fixture', TRUE, FALSE),
        (retired, 'Inactive fixture', FALSE, FALSE),
        (study, 'Study fixture', TRUE, TRUE);
    INSERT INTO students(id, full_name, is_active) VALUES
        (first_id, 'Z fixture', TRUE), (second_id, 'A fixture', TRUE),
        (former, 'Inactive fixture', FALSE), (joined, 'January only', TRUE),
        (left_early, 'December only', TRUE);
    INSERT INTO sessions(class_id, session_date)
    SELECT regular, d FROM unnest(ARRAY[
        DATE '2099-11-30', '2099-12-03', '2099-12-28', '2099-12-31',
        '2100-01-01', '2100-01-04', today, '2100-01-11'
    ]) d;
    INSERT INTO sessions(class_id, session_date) VALUES (retired, today), (study, today);
    INSERT INTO attendance_records(session_id, student_id, status)
    SELECT s.id, m.student_id, m.status
    FROM (VALUES
        (DATE '2099-11-30', first_id, 'present'),
        ('2099-12-03', first_id, 'present'),
        ('2099-12-28', first_id, 'absent'),
        ('2099-12-31', first_id, 'late'),
        ('2099-12-31', second_id, 'absent'),
        ('2099-12-31', left_early, 'present'),
        ('2099-12-31', former, 'present'),
        ('2100-01-01', first_id, 'present'),
        ('2100-01-04', first_id, 'absent'),
        ('2100-01-04', second_id, 'present'),
        (today, first_id, 'late'),
        (today, joined, 'absent'),
        (today, former, 'present'),
        ('2100-01-11', first_id, 'present')
    ) AS m(day, student_id, status)
    JOIN sessions s ON s.class_id = regular AND s.session_date = m.day;
    INSERT INTO attendance_records(session_id, student_id, status)
    SELECT id, first_id, 'present' FROM sessions WHERE class_id IN (retired, study);
    SET LOCAL app.suppress_audit = 'off';

    SET LOCAL ROLE anon;
    BEGIN
        PERFORM public.get_attendance_trends(today, 2, TRUE);
        RAISE EXCEPTION 'anonymous trend read';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    SET LOCAL ROLE service_role;
    BEGIN
        PERFORM public.get_attendance_trends(today, 2, TRUE);
        RAISE EXCEPTION 'service role trend read';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claim.role', 'authenticated', TRUE);
    PERFORM set_config('request.jwt.claims', '{}', TRUE);
    FOREACH actor IN ARRAY ARRAY[staff, teacher, family, gen_random_uuid(), NULL, staff] LOOP
        PERFORM set_config('request.jwt.claim.sub', COALESCE(actor::TEXT, ''), TRUE);
        BEGIN
            result := public.get_attendance_trends(today, 2, TRUE);
            ASSERT actor IS NOT DISTINCT FROM staff, 'non-admin trend read';
            ASSERT result = expected, 'unexpected trend counts, ordering or fields';
        EXCEPTION WHEN insufficient_privilege THEN
            ASSERT actor IS DISTINCT FROM staff, 'admin denied';
        END;
    END LOOP;

    ASSERT public.get_attendance_trends(today, 0, FALSE) = empty_result;
    ASSERT public.get_attendance_trends('2099-10-01', 2, TRUE) = empty_result;
    ASSERT public.get_attendance_trends(today, 0, TRUE) = jsonb_set(expected, '{weekly}', '[]');
    ASSERT public.get_attendance_trends(today, 2, FALSE) = jsonb_set(expected, '{monthly}', '[]');
    ASSERT public.get_attendance_trends(today, 1, TRUE) = expected #- '{weekly,0}';
    ASSERT public.get_attendance_trends(today, 104, TRUE) = jsonb_insert(
        expected, '{weekly,0}', '{"week_start":"2099-11-30","total":2,"attended":2}'
    ), 'weekly history changed monthly counts or filled empty weeks';
    ASSERT public.get_attendance_trends('2100-01-01', 0, TRUE) = empty_result;

    FOR invalid IN SELECT * FROM (VALUES
        (NULL::DATE, 2, TRUE), ('infinity', 2, TRUE), ('-infinity', 2, TRUE),
        (today, NULL, TRUE), (today, -1, TRUE), (today, 105, TRUE), (today, 0, NULL)
    ) AS args(day, weeks, monthly) LOOP
        BEGIN
            PERFORM public.get_attendance_trends(invalid.day, invalid.weeks, invalid.monthly);
            RAISE EXCEPTION 'invalid trend parameters accepted';
        EXCEPTION WHEN invalid_parameter_value THEN NULL;
        END;
    END LOOP;

    RESET ROLE;
    UPDATE feature_flags SET enabled = TRUE WHERE key = 'test_mode';
    SET LOCAL ROLE authenticated;
    result := public.get_attendance_trends(today, 2, TRUE);
    ASSERT result = jsonb_set(jsonb_set(jsonb_set(jsonb_set(expected,
        '{weekly,0,total}', '5'), '{weekly,0,attended}', '3'),
        '{monthly,0,current_total}', '3'), '{monthly,0,current_attended}', '2'),
        'Friday must count in January and the week starting in December in test mode';
END;
$$;

ROLLBACK;
\echo 'attendance_trends_test: all assertions passed'
