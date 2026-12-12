-- Local regression for the centre-wide kiosk. No seed or NFC objects required.
BEGIN;
SET LOCAL plpgsql.check_asserts = on;

CREATE FUNCTION pg_temp.fixture(n INTEGER) RETURNS UUID LANGUAGE SQL AS $$
    SELECT ('64000000-0000-0000-0000-' || lpad(n::TEXT, 12, '0'))::UUID
$$;

CREATE FUNCTION pg_temp.target(n INTEGER, observed TIMESTAMPTZ DEFAULT NULL)
RETURNS JSONB LANGUAGE SQL AS $$
    SELECT jsonb_build_object('session_id', pg_temp.fixture(n),
                              'observed_marked_at', observed,
                              'client_mutation_id', gen_random_uuid())
$$;

CREATE FUNCTION pg_temp.kiosk_rows() RETURNS TABLE (
    session_id UUID, class_name TEXT, ended_at TIMESTAMPTZ,
    student_id UUID, full_name TEXT, status TEXT, marked_at TIMESTAMPTZ,
    late_reason TEXT, absence_informed BOOLEAN
) LANGUAGE SQL AS $$
    SELECT s.session_id, s.class_name, s.ended_at, r.*
    FROM json_to_recordset(get_kiosk_roster()) AS s(
        session_id UUID, class_name TEXT, ended_at TIMESTAMPTZ, roster JSON
    ) CROSS JOIN LATERAL json_to_recordset(s.roster) AS r(
        student_id UUID, full_name TEXT, status TEXT, marked_at TIMESTAMPTZ,
        late_reason TEXT, absence_informed BOOLEAN
    )
$$;

CREATE FUNCTION pg_temp.observed(student UUID) RETURNS JSONB LANGUAGE SQL AS $$
    SELECT jsonb_agg(pg_temp.target(k, marked_at) ORDER BY k)
    FROM generate_series(1, 3) AS k JOIN pg_temp.kiosk_rows() ON session_id = pg_temp.fixture(k)
    WHERE student_id = student
$$;

CREATE FUNCTION pg_temp.reject(expected TEXT, student UUID, batch JSONB,
                               action TEXT, informed BOOLEAN DEFAULT NULL)
RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
    BEGIN
        PERFORM apply_kiosk_attendance(student, batch, action, informed);
    EXCEPTION WHEN OTHERS THEN
        IF SQLSTATE <> expected THEN RAISE; END IF;
        RETURN;
    END;
    RAISE EXCEPTION 'expected % for % on %', expected, action, batch;
END;
$$;

DO $$
DECLARE
    today_sg DATE := (now() AT TIME ZONE 'Asia/Singapore')::DATE;
    admin_id UUID := gen_random_uuid();
    other_admin UUID := gen_random_uuid();
    tutor_id UUID := gen_random_uuid();
    parent_id UUID := gen_random_uuid();
    child UUID := gen_random_uuid();
    inactive UUID := gen_random_uuid();
    unlinked UUID := gen_random_uuid();
    expired UUID := gen_random_uuid();
    future UUID := gen_random_uuid();
    actor UUID;
    n INTEGER;
    first_item JSONB := pg_temp.target(1);
    empty_pair JSONB := jsonb_build_array(first_item, pg_temp.target(2));
    sign_in_batch JSONB;
    batch JSONB;
    result JSONB;
    before_write TIMESTAMPTZ;
    first_mark TIMESTAMPTZ;
    second_mark TIMESTAMPTZ;
    departure dismissals%ROWTYPE;
    retry dismissals%ROWTYPE;
    correction RECORD;
BEGIN
    INSERT INTO auth.users (id, email, role, aud)
    SELECT id, id::TEXT || '@example.invalid', 'authenticated', 'authenticated'
    FROM unnest(ARRAY[admin_id, other_admin, tutor_id, parent_id]) AS u(id);
    UPDATE profiles SET role = 'admin' WHERE id IN (admin_id, other_admin);
    UPDATE profiles SET role = 'tutor' WHERE id = tutor_id;

    INSERT INTO classes (id, name, schedule_time, is_active, is_study_space) VALUES
        (pg_temp.fixture(101), 'Unscheduled', NULL, TRUE, FALSE),
        (pg_temp.fixture(102), 'Started', NULL, TRUE, FALSE),
        (pg_temp.fixture(103), 'Scheduled', '00:00', TRUE, FALSE),
        (pg_temp.fixture(104), 'Ended', NULL, TRUE, FALSE),
        (pg_temp.fixture(105), 'Inactive', NULL, FALSE, FALSE),
        (pg_temp.fixture(106), 'Study Space', NULL, TRUE, TRUE),
        (pg_temp.fixture(109), 'Empty', NULL, TRUE, FALSE);
    INSERT INTO class_tutor_assignments (class_id, tutor_id, assigned_from)
        VALUES (pg_temp.fixture(101), tutor_id, today_sg - 1);
    PERFORM set_config('app.retrospective_session_create', 'on', TRUE);
    INSERT INTO sessions (id, class_id, session_date, started_at, ended_at) VALUES
        (pg_temp.fixture(1), pg_temp.fixture(101), today_sg, NULL, NULL),
        (pg_temp.fixture(2), pg_temp.fixture(102), today_sg, now() - interval '1 hour', NULL),
        (pg_temp.fixture(3), pg_temp.fixture(103), today_sg, NULL, NULL),
        (pg_temp.fixture(4), pg_temp.fixture(104), today_sg, now() - interval '2 hours', now()),
        (pg_temp.fixture(5), pg_temp.fixture(105), today_sg, NULL, NULL),
        (pg_temp.fixture(6), pg_temp.fixture(106), today_sg, NULL, NULL),
        (pg_temp.fixture(7), pg_temp.fixture(101), today_sg - 1, NULL, NULL),
        (pg_temp.fixture(8), pg_temp.fixture(101), today_sg + 1, NULL, NULL),
        (pg_temp.fixture(9), pg_temp.fixture(109), today_sg, NULL, NULL);
    PERFORM set_config('app.retrospective_session_create', 'off', TRUE);

    INSERT INTO students (id, full_name, is_active) VALUES
        (child, 'Kiosk fixture', TRUE), (inactive, 'Inactive', FALSE),
        (unlinked, 'Unlinked', TRUE), (expired, 'Expired', TRUE), (future, 'Future', TRUE);
    INSERT INTO parent_student_links (parent_id, student_id) VALUES (parent_id, child);
    INSERT INTO enrollments (student_id, class_id, enrolled_at, unenrolled_at, is_active)
    SELECT child, pg_temp.fixture(k), now() - interval '5 days',
           CASE WHEN k = 102 THEN now() END, k <> 102
    FROM generate_series(101, 106) AS k;
    INSERT INTO enrollments (student_id, class_id, enrolled_at, unenrolled_at, is_active) VALUES
        (inactive, pg_temp.fixture(101), now(), NULL, TRUE),
        (expired, pg_temp.fixture(101), now() - interval '5 days', now() - interval '1 day', FALSE),
        (future, pg_temp.fixture(101), now() + interval '1 day', NULL, TRUE);

    ASSERT NOT has_function_privilege('anon', 'public.get_kiosk_roster()', 'EXECUTE');
    ASSERT NOT has_function_privilege('anon',
        'public.apply_kiosk_attendance(uuid,jsonb,text,boolean)', 'EXECUTE');
    -- Make a mistaken CURRENT_DATE filter fail regardless of when the test runs.
    PERFORM set_config('TimeZone', CASE WHEN (now() AT TIME ZONE 'Asia/Singapore')::TIME < '20:00'
        THEN 'Etc/GMT+12' ELSE 'Pacific/Kiritimati' END, TRUE);
    ASSERT current_date <> today_sg;
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claim.role', 'authenticated', TRUE);
    PERFORM set_config('request.jwt.claims', '{}', TRUE);
    FOREACH actor IN ARRAY ARRAY[tutor_id, parent_id, gen_random_uuid(), NULL] LOOP
        PERFORM set_config('request.jwt.claim.sub', coalesce(actor::TEXT, ''), TRUE);
        IF actor = tutor_id THEN ASSERT is_tutor() AND tutor_owns_class(pg_temp.fixture(101)); END IF;
        IF actor = parent_id THEN ASSERT is_parent(); END IF;
        BEGIN
            PERFORM get_kiosk_roster();
            RAISE EXCEPTION 'non-admin could read the kiosk';
        EXCEPTION WHEN insufficient_privilege THEN NULL;
        END;
        PERFORM pg_temp.reject('42501', child, jsonb_build_array(first_item), 'sign_in');
    END LOOP;

    PERFORM set_config('request.jwt.claim.sub', admin_id::TEXT, TRUE);
    ASSERT is_admin();
    ASSERT (SELECT array_agg((item->>'session_id')::UUID ORDER BY ord)
            FROM json_array_elements(get_kiosk_roster()) WITH ORDINALITY AS board(item, ord)
            WHERE (item->>'session_id')::UUID BETWEEN pg_temp.fixture(1) AND pg_temp.fixture(9))
        = ARRAY[pg_temp.fixture(1), pg_temp.fixture(2), pg_temp.fixture(3), pg_temp.fixture(4), pg_temp.fixture(9)];
    ASSERT (SELECT item::JSONB FROM json_array_elements(get_kiosk_roster()) AS item
            WHERE item->>'session_id' = pg_temp.fixture(9)::TEXT)
        = jsonb_build_object('session_id', pg_temp.fixture(9), 'class_name', 'Empty',
                             'ended_at', NULL, 'roster', '[]'::JSONB);
    -- Session 2 includes a student whose enrollment ends today, as in get_session_roster.
    ASSERT (SELECT array_agg(session_id ORDER BY session_id)
            FROM pg_temp.kiosk_rows()
            WHERE session_id BETWEEN pg_temp.fixture(1) AND pg_temp.fixture(8))
        = ARRAY[pg_temp.fixture(1), pg_temp.fixture(2), pg_temp.fixture(3), pg_temp.fixture(4)];
    ASSERT (SELECT array_agg(class_name ORDER BY session_id) FROM pg_temp.kiosk_rows()
            WHERE student_id = child) = ARRAY['Unscheduled', 'Started', 'Scheduled', 'Ended'];
    ASSERT (SELECT count(*) FROM pg_temp.kiosk_rows()
            WHERE student_id = child AND full_name = 'Kiosk fixture'
              AND status IS NULL AND marked_at IS NULL
              AND (ended_at IS NOT NULL) = (session_id = pg_temp.fixture(4))) = 4;
    FOREACH actor IN ARRAY ARRAY[inactive, unlinked, expired, future] LOOP
        PERFORM pg_temp.reject('23514', actor, jsonb_build_array(first_item), 'present');
    END LOOP;
    FOR n IN 5..8 LOOP
        PERFORM pg_temp.reject('23514', child, jsonb_build_array(pg_temp.target(n)), 'clear');
    END LOOP;
    PERFORM pg_temp.reject('TA001', child, jsonb_build_array(first_item, pg_temp.target(4)), 'sign_in');
    PERFORM pg_temp.reject('22023', child, '[]', 'sign_in');
    PERFORM pg_temp.reject('22023', child,
        (SELECT jsonb_agg(pg_temp.target(k)) FROM generate_series(1, 101) AS k), 'sign_in');
    PERFORM pg_temp.reject('22023', child, jsonb_build_array(first_item - 'observed_marked_at'), 'present');
    PERFORM pg_temp.reject('22023', child,
        jsonb_set(empty_pair, '{1,observed_marked_at}', '"invalid"'), 'present');
    PERFORM pg_temp.reject('22023', child,
        jsonb_set(empty_pair, '{1,client_mutation_id}', '"invalid"'), 'present');
    PERFORM pg_temp.reject('22023', child, jsonb_build_array(first_item, pg_temp.target(1)), 'sign_in');
    PERFORM pg_temp.reject('22023', child,
        jsonb_set(empty_pair, '{1,client_mutation_id}', first_item->'client_mutation_id'), 'sign_in');
    PERFORM pg_temp.reject('22023', child, empty_pair, 'present', TRUE);
    PERFORM pg_temp.reject('22023', child, jsonb_set(empty_pair, '{1,late_reason}', 'true'), 'late');
    PERFORM pg_temp.reject('22023', child, jsonb_set(empty_pair, '{1,late_reason}', '"Bus"'), 'present');
    PERFORM pg_temp.reject('22001', child,
        jsonb_set(empty_pair, '{1,late_reason}', to_jsonb(repeat('A', 1001))), 'late');
    PERFORM pg_temp.reject('22023', child, empty_pair, 'excused');
    ASSERT NOT EXISTS (SELECT FROM attendance_records WHERE student_id = child);

    -- A mark from another device arrives after the board observed two empty rows.
    INSERT INTO attendance_records (session_id, student_id, status, notes, late_reason, client_mutation_id)
    VALUES (pg_temp.fixture(2), child, 'late', 'Keep this note', 'Bus', gen_random_uuid()::TEXT);
    SELECT marked_at INTO STRICT second_mark FROM pg_temp.kiosk_rows()
        WHERE student_id = child AND session_id = pg_temp.fixture(2) AND late_reason = 'Bus';
    PERFORM pg_temp.reject('TA002', child, empty_pair, 'sign_in');
    ASSERT NOT EXISTS (SELECT FROM attendance_records WHERE student_id = child AND session_id = pg_temp.fixture(1));
    batch := jsonb_build_array(first_item, pg_temp.target(2, second_mark));
    PERFORM pg_temp.reject('TA002', child, batch, 'sign_in');
    PERFORM apply_kiosk_attendance(child, batch, 'absent', TRUE);
    ASSERT (SELECT count(*) FROM pg_temp.kiosk_rows()
            WHERE student_id = child AND status = 'absent' AND absence_informed) = 2;

    SELECT marked_at INTO STRICT first_mark FROM pg_temp.kiosk_rows()
        WHERE student_id = child AND session_id = pg_temp.fixture(1);
    SELECT marked_at INTO STRICT second_mark FROM pg_temp.kiosk_rows()
        WHERE student_id = child AND session_id = pg_temp.fixture(2);
    batch := jsonb_build_array(pg_temp.target(1, first_mark), pg_temp.target(2, second_mark - interval '1 microsecond'));
    PERFORM pg_temp.reject('TA002', child, batch, 'late');
    PERFORM pg_temp.reject('TA002', child, batch, 'clear');
    ASSERT (SELECT count(*) FROM attendance_records
            WHERE student_id = child AND status = 'absent' AND absence_informed
              AND (session_id, marked_at) IN ((pg_temp.fixture(1), first_mark), (pg_temp.fixture(2), second_mark))) = 2;

    -- A new arrival may replace a known absence. Each class uses its own clock.
    sign_in_batch := jsonb_build_array(pg_temp.target(1, first_mark), pg_temp.target(2, second_mark), pg_temp.target(3));
    before_write := clock_timestamp();
    result := apply_kiosk_attendance(child, sign_in_batch, 'sign_in');
    ASSERT current_setting('app.attendance_offline_sync', TRUE) IS DISTINCT FROM 'on';
    ASSERT current_setting('app.attendance_clear', TRUE) IS DISTINCT FROM 'on';
    ASSERT jsonb_array_length(result) = 3 AND result @> jsonb_build_array(
        jsonb_build_object('session_id', pg_temp.fixture(1), 'status', 'present'),
        jsonb_build_object('session_id', pg_temp.fixture(2), 'status', 'late'),
        jsonb_build_object('session_id', pg_temp.fixture(3), 'status', 'late'));
    ASSERT (SELECT count(*) FROM attendance_records
            WHERE student_id = child AND marked_by = admin_id
              AND marked_at BETWEEN before_write AND clock_timestamp()
              AND absence_informed IS NULL AND late_reason IS NULL
              AND status = CASE WHEN session_id = pg_temp.fixture(1) THEN 'present' ELSE 'late' END) = 3;
    ASSERT (SELECT notes FROM attendance_records
            WHERE student_id = child AND session_id = pg_temp.fixture(2)) = 'Keep this note';
    IF to_regprocedure('public.nfc_sign_in_status(time,timestamptz,timestamptz)') IS NOT NULL THEN
        RESET ROLE;
        ASSERT (SELECT count(*) FROM attendance_records a
                JOIN sessions s ON s.id = a.session_id
                JOIN classes c ON c.id = s.class_id
                WHERE a.student_id = child AND a.status =
                    public.nfc_sign_in_status(c.schedule_time, s.started_at, a.marked_at)) = 3,
               'kiosk and arrival station must classify the same arrival identically';
        SET LOCAL ROLE authenticated;
    END IF;
    before_write := clock_timestamp();
    ASSERT apply_kiosk_attendance(child, sign_in_batch, 'sign_in') = result;
    ASSERT NOT EXISTS (SELECT FROM attendance_records WHERE student_id = child AND marked_at > before_write);
    PERFORM set_config('request.jwt.claim.sub', other_admin::TEXT, TRUE);
    PERFORM pg_temp.reject('23505', child, sign_in_batch, 'sign_in');
    PERFORM set_config('request.jwt.claim.sub', admin_id::TEXT, TRUE);

    PERFORM pg_temp.reject('TA002', child,
        jsonb_build_array(pg_temp.observed(child)->0), 'sign_in');
    batch := jsonb_set(pg_temp.observed(child), '{1,late_reason}', '"  Delayed bus  "');
    result := apply_kiosk_attendance(child, batch, 'late');
    ASSERT result -> 1 = jsonb_build_object(
        'session_id', pg_temp.fixture(2), 'status', 'late',
        'marked_at', (SELECT marked_at FROM attendance_records
            WHERE session_id = pg_temp.fixture(2) AND student_id = child),
        'late_reason', 'Delayed bus', 'absence_informed', NULL
    ), 'native clients need the exact persisted observation to make their next correction';
    SELECT jsonb_agg(pg_temp.target(ordinal::INTEGER, (item->>'marked_at')::TIMESTAMPTZ))
    INTO batch FROM jsonb_array_elements(result) WITH ORDINALITY AS receipts(item, ordinal);
    result := apply_kiosk_attendance(child, batch, 'late');
    ASSERT result #>> '{1,late_reason}' = 'Delayed bus', 'omitting a reason must preserve it';
    FOREACH actor IN ARRAY ARRAY[tutor_id, parent_id] LOOP
        PERFORM set_config('request.jwt.claim.sub', actor::TEXT, TRUE);
        BEGIN
            INSERT INTO dismissals(session_id, student_id, dismissed_at)
            VALUES (pg_temp.fixture(3), child, now());
            RAISE EXCEPTION 'non-admin dismissed a child';
        EXCEPTION WHEN insufficient_privilege THEN NULL;
        END;
    END LOOP;
    PERFORM set_config('request.jwt.claim.sub', admin_id::TEXT, TRUE);
    INSERT INTO dismissals(session_id, student_id, dismissed_at)
    VALUES (pg_temp.fixture(3), child, now())
    RETURNING * INTO STRICT departure;
    ASSERT departure.dismissed_by = admin_id;
    PERFORM set_config('request.jwt.claim.sub', other_admin::TEXT, TRUE);
    INSERT INTO dismissals(session_id, student_id, dismissed_at)
    VALUES (pg_temp.fixture(3), child, now() + INTERVAL '1 minute')
    ON CONFLICT (session_id, student_id) DO UPDATE
        SET session_id = EXCLUDED.session_id, student_id = EXCLUDED.student_id,
            dismissed_at = EXCLUDED.dismissed_at
    RETURNING * INTO STRICT retry;
    ASSERT retry IS NOT DISTINCT FROM departure, 'retry rewrote a departure';
    FOREACH actor IN ARRAY ARRAY[tutor_id, parent_id] LOOP
        PERFORM set_config('request.jwt.claim.sub', actor::TEXT, TRUE);
        DELETE FROM dismissals WHERE id = departure.id;
        ASSERT NOT FOUND, 'non-admin undid a dismissal';
        UPDATE dismissals SET dismissed_at = NOW() WHERE id = departure.id;
        ASSERT NOT FOUND, 'non-admin changed a dismissal';
    END LOOP;
    PERFORM set_config('request.jwt.claim.sub', admin_id::TEXT, TRUE);
    batch := pg_temp.observed(child);
    PERFORM pg_temp.reject('TA003', child, batch, 'clear');
    PERFORM pg_temp.reject('TA003', child, batch, 'absent', FALSE);
    ASSERT (SELECT count(*) FROM attendance_records WHERE student_id = child AND status = 'late') = 3;
    DELETE FROM dismissals WHERE session_id = pg_temp.fixture(3) AND student_id = child;
    ASSERT FOUND, 'admin could not undo dismissal';
    FOR correction IN
        SELECT * FROM (VALUES ('late', NULL), ('present', NULL), ('absent', FALSE), ('absent', NULL))
            AS changes(action, informed)
    LOOP
        PERFORM apply_kiosk_attendance(child, pg_temp.observed(child), correction.action, correction.informed);
        ASSERT (SELECT count(*) FROM attendance_records WHERE student_id = child
                AND status = correction.action AND absence_informed IS NOT DISTINCT FROM correction.informed) = 3;
    END LOOP;
    result := apply_kiosk_attendance(child, pg_temp.observed(child), 'clear');
    ASSERT NOT EXISTS (
        SELECT FROM jsonb_array_elements(result) row_data WHERE
            (row_data - 'session_id') <> '{"status":null,"marked_at":null,"absence_informed":null,"late_reason":null}'
    ), 'clear must return explicit nulls for subsequent insert-only marks';
    ASSERT current_setting('app.attendance_offline_sync', TRUE) IS DISTINCT FROM 'on';
    ASSERT current_setting('app.attendance_clear', TRUE) IS DISTINCT FROM 'on';
    ASSERT jsonb_array_length(result) = 3 AND result @> jsonb_build_array(
        jsonb_build_object('session_id', pg_temp.fixture(1), 'status', NULL),
        jsonb_build_object('session_id', pg_temp.fixture(2), 'status', NULL),
        jsonb_build_object('session_id', pg_temp.fixture(3), 'status', NULL));
    -- A delayed replay of the original sign-in must not resurrect cleared records.
    PERFORM apply_kiosk_attendance(child, sign_in_batch, 'sign_in');
    ASSERT NOT EXISTS (SELECT FROM attendance_records WHERE student_id = child);
    ASSERT (SELECT count(*) FROM pg_temp.kiosk_rows()
            WHERE student_id = child AND status IS NULL AND marked_at IS NULL) = 4;
END;
$$;

ROLLBACK;
\echo 'kiosk_attendance_test: all assertions passed'
