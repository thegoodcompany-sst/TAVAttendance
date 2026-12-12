BEGIN;
SET LOCAL plpgsql.check_asserts = on;
SET LOCAL plan_cache_mode = force_generic_plan;
SET LOCAL TIME ZONE 'America/Los_Angeles';
ALTER TABLE attendance_records DISABLE TRIGGER trg_notify_parent;

DO $$
DECLARE
    staff CONSTANT UUID := '00000000-0000-0000-0000-000000000001';
    teacher CONSTANT UUID := '00000000-0000-0000-0000-000000000002';
    family CONSTANT UUID := '00000000-0000-0000-0000-000000000003';
    substitute UUID := gen_random_uuid();
    assigned UUID := gen_random_uuid();
    covered UUID := gen_random_uuid();
    expired UUID := gen_random_uuid();
    future UUID := gen_random_uuid();
    subjects UUID[] := ARRAY[assigned, covered, expired, future];
    enrolled UUID := gen_random_uuid();
    withdrawn UUID := gen_random_uuid();
    stranger UUID := gen_random_uuid();
    today DATE := (now() AT TIME ZONE 'Asia/Singapore')::date;
    original attendance_records[];
    fixture_ids UUID[];
    target UUID;
    actor UUID;
    expected UUID[];
    actual UUID[];
    session_count INTEGER;
BEGIN
    INSERT INTO auth.users(id, email, role, aud)
    VALUES (substitute, substitute::TEXT || '@example.invalid', 'authenticated', 'authenticated');
    UPDATE profiles SET role = 'tutor' WHERE id = substitute;
    INSERT INTO classes (id, name) SELECT id, 'Access fixture' FROM unnest(subjects) id;
    INSERT INTO class_tutor_assignments (class_id, tutor_id, assigned_from, assigned_until) VALUES
        (assigned, teacher, today, today), (expired, teacher, today - 10, today - 1),
        (future, teacher, today + 1, NULL);
    INSERT INTO students (id, full_name) VALUES
        (enrolled, 'Current'), (withdrawn, 'Former'), (stranger, 'Not enrolled');
    INSERT INTO enrollments (class_id, student_id, enrolled_at, unenrolled_at, is_active)
    SELECT id, enrolled, now() - INTERVAL '20 days', NULL::timestamptz, TRUE FROM unnest(subjects) id
    UNION ALL
    SELECT id, withdrawn, (today - 7 + TIME '23:59') AT TIME ZONE 'Asia/Singapore',
           (today - 1 + TIME '00:01') AT TIME ZONE 'Asia/Singapore', FALSE FROM unnest(subjects) id;

    -- Include out-of-scope marks so an overbroad read has observable consequences.
    SET LOCAL app.suppress_audit = 'on';
    INSERT INTO sessions (class_id, session_date, sub_tutor_id)
    SELECT id, today + n, CASE id WHEN assigned THEN substitute WHEN covered THEN teacher END
    FROM unnest(subjects) id CROSS JOIN unnest(ARRAY[-8, -7, -1, 0, 1]) n;
    INSERT INTO attendance_records (session_id, student_id, status)
    SELECT s.id, child, 'present' FROM sessions s
    CROSS JOIN unnest(ARRAY[enrolled, withdrawn, stranger]) child WHERE s.class_id = ANY(subjects);
    SET LOCAL app.suppress_audit = 'off';
    SELECT array_agg(r), array_agg(r.id) INTO original, fixture_ids
    FROM attendance_records r WHERE student_id IN (enrolled, withdrawn, stranger);
    ASSERT cardinality(original) = 60;
    SELECT id INTO STRICT target FROM sessions WHERE class_id = assigned AND session_date = today;

    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claim.role', 'authenticated', TRUE);
    PERFORM set_config('request.jwt.claims', '{}', TRUE);
    FOREACH actor IN ARRAY ARRAY[teacher, family, staff, substitute, NULL, teacher] LOOP
        PERFORM set_config('request.jwt.claim.sub', coalesce(actor::text, ''), TRUE);
        SELECT count(*) INTO session_count FROM sessions WHERE class_id = ANY(subjects);
        ASSERT session_count = CASE actor WHEN staff THEN 20 WHEN teacher THEN 8
                                         WHEN substitute THEN 3 ELSE 0 END;
        ASSERT (SELECT count(*) FROM classes WHERE id = ANY(subjects)) =
            CASE actor WHEN staff THEN 4 WHEN teacher THEN 1 ELSE 0 END;
        ASSERT (SELECT count(*) FROM enrollments WHERE class_id = ANY(subjects)) =
            CASE actor WHEN staff THEN 8 WHEN teacher THEN 2 ELSE 0 END;

        -- Evaluate the original permission helper on the entire fixture, before RLS filters it.
        SELECT array_agg(r.id ORDER BY r.id) INTO expected FROM unnest(original) r
        WHERE public.is_admin() OR public.student_is_enrolled_for_session(r.session_id, r.student_id);
        SELECT array_agg(id ORDER BY id) INTO actual FROM attendance_records WHERE id = ANY(fixture_ids);
        ASSERT actual IS NOT DISTINCT FROM expected, 'historical attendance visibility changed';
        ASSERT COALESCE(cardinality(actual), 0) =
            CASE actor WHEN staff THEN 60 WHEN teacher THEN 12 WHEN substitute THEN 5 ELSE 0 END;
    END LOOP;

    UPDATE attendance_records SET status = 'late', client_mutation_id = gen_random_uuid()::text
    WHERE session_id = target AND student_id = enrolled;
    ASSERT FOUND, 'assigned correction failed';
    UPDATE attendance_records SET status = 'late', client_mutation_id = gen_random_uuid()::text
    WHERE session_id = target AND student_id = withdrawn;
    ASSERT NOT FOUND, 'correction outside enrolment window succeeded';
    INSERT INTO attendance_records(session_id, student_id, status, client_mutation_id)
    VALUES (target, enrolled, 'present', gen_random_uuid()::text)
    ON CONFLICT (session_id, student_id) DO UPDATE
    SET status = EXCLUDED.status, client_mutation_id = EXCLUDED.client_mutation_id;
    ASSERT FOUND, 'assigned upsert failed';
    PERFORM set_config('request.jwt.claim.sub', family::text, TRUE);
    BEGIN
        INSERT INTO attendance_records(session_id, student_id, status, client_mutation_id)
        VALUES (target, enrolled, 'absent', gen_random_uuid()::text)
        ON CONFLICT (session_id, student_id) DO UPDATE
        SET status = EXCLUDED.status, client_mutation_id = EXCLUDED.client_mutation_id;
        RAISE EXCEPTION 'parent edited attendance';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
END;
$$;

ROLLBACK;
\echo 'tutor_read_scope_test: all assertions passed'
