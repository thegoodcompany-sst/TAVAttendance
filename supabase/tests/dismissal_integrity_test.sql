-- Run with psql -v ON_ERROR_STOP=1 against a seeded local database.
BEGIN;

-- Keep notification delivery and Vault outside this transaction's scope.
ALTER TABLE attendance_records DISABLE TRIGGER trg_notify_parent;
ALTER TABLE dismissals DISABLE TRIGGER trg_notify_parent_dismissal;
UPDATE feature_flags SET enabled = TRUE WHERE key IN ('parent_portal', 'push_notifications');

DO $$
DECLARE
    admin_id CONSTANT UUID := '00000000-0000-0000-0000-000000000001';
    tutor_id CONSTANT UUID := '00000000-0000-0000-0000-000000000002';
    parent_id CONSTANT UUID := '00000000-0000-0000-0000-000000000003';
    today DATE := (NOW() AT TIME ZONE 'Asia/Singapore')::DATE;
    main_class UUID := gen_random_uuid();
    cover_class UUID := gen_random_uuid();
    main_session UUID := gen_random_uuid();
    cover_session UUID := gen_random_uuid();
    child UUID := gen_random_uuid();
    peer UUID := gen_random_uuid();
    departure UUID := gen_random_uuid();
    target UUID;
    attempted_status TEXT;
    original attendance_records%ROWTYPE;
BEGIN
    INSERT INTO classes (id, name) VALUES
        (main_class, 'Dismissal test'), (cover_class, 'Dismissal cover test');
    INSERT INTO class_tutor_assignments (class_id, tutor_id, assigned_from)
    VALUES (main_class, tutor_id, today - 1);
    INSERT INTO sessions (id, class_id, session_date, sub_tutor_id) VALUES
        (main_session, main_class, today, NULL),
        (cover_session, cover_class, today, tutor_id);
    INSERT INTO students (id, full_name) VALUES
        (child, 'Dismissal test child'), (peer, 'Dismissal test peer');
    INSERT INTO enrollments (student_id, class_id, enrolled_at) VALUES
        (child, main_class, NOW() - INTERVAL '1 day'),
        (child, cover_class, NOW() - INTERVAL '1 day'),
        (peer, main_class, NOW() - INTERVAL '1 day');
    INSERT INTO parent_student_links (parent_id, student_id) VALUES (parent_id, child);

    PERFORM set_config('request.jwt.claim.role', 'authenticated', TRUE);
    PERFORM set_config('request.jwt.claim.sub', admin_id::TEXT, TRUE);
    INSERT INTO attendance_records (session_id, student_id, status, client_mutation_id)
    VALUES (main_session, child, 'present', 'dismissal-main'),
           (main_session, peer, 'absent', 'dismissal-peer');

    BEGIN
        INSERT INTO dismissals (session_id, student_id, dismissed_at)
        VALUES (cover_session, child, NOW());
        RAISE EXCEPTION 'attendance in another session allowed dismissal';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    BEGIN
        INSERT INTO dismissals (session_id, student_id, dismissed_at)
        VALUES (main_session, peer, NOW());
        RAISE EXCEPTION 'absent child could be dismissed';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    INSERT INTO dismissals (id, session_id, student_id, dismissed_at)
    VALUES (departure, main_session, child, NOW());
    BEGIN
        UPDATE dismissals SET session_id = cover_session WHERE id = departure;
        RAISE EXCEPTION 'active dismissal moved to an unmarked session';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    BEGIN
        UPDATE dismissals SET student_id = peer WHERE id = departure;
        RAISE EXCEPTION 'active dismissal moved to an absent student';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    BEGIN
        UPDATE dismissals SET student_id = NULL WHERE id = departure;
        RAISE EXCEPTION 'active dismissal lost its student';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    BEGIN
        UPDATE dismissals SET session_id = NULL WHERE id = departure;
        RAISE EXCEPTION 'active dismissal lost its session';
    EXCEPTION WHEN check_violation THEN NULL;
    END;

    -- Exercise the dismissal guard independently of 038's identity check.
    PERFORM set_config('app.suppress_audit', 'on', TRUE);
    BEGIN
        UPDATE attendance_records SET session_id = cover_session
        WHERE session_id = main_session AND student_id = child;
        SET CONSTRAINTS check_reassigned_attendance IMMEDIATE;
        RAISE EXCEPTION 'attendance moved away from an active dismissal';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    PERFORM set_config('app.suppress_audit', 'off', TRUE);

    INSERT INTO attendance_records (session_id, student_id, status, client_mutation_id)
    VALUES (cover_session, child, 'late', 'dismissal-cover');
    INSERT INTO dismissals (session_id, student_id, dismissed_at)
    VALUES (cover_session, child, NOW());
    PERFORM set_config('app.suppress_audit', 'on', TRUE);
    BEGIN
        UPDATE attendance_records SET student_id = peer
        WHERE session_id = cover_session AND student_id = child;
        SET CONSTRAINTS check_reassigned_attendance IMMEDIATE;
        RAISE EXCEPTION 'attendance transferred to another student after dismissal';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    PERFORM set_config('app.suppress_audit', 'off', TRUE);

    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claim.sub', parent_id::TEXT, TRUE);
    PERFORM mark_safely_home(departure);
    ASSERT EXISTS (SELECT FROM get_parent_dismissals()
                   WHERE id = departure AND safely_home_at IS NOT NULL),
           'parent confirmation did not persist';

    PERFORM set_config('request.jwt.claim.sub', tutor_id::TEXT, TRUE);
    ASSERT NOT EXISTS (SELECT FROM dismissals WHERE student_id = child),
           'fixture must exercise RLS-hidden dismissals';
    FOREACH target IN ARRAY ARRAY[main_session, cover_session] LOOP
        UPDATE attendance_records
        SET status = CASE status WHEN 'present' THEN 'late' ELSE 'present' END,
            notes = 'Corrected arrival'
        WHERE session_id = target AND student_id = child;
        ASSERT FOUND, 'assigned or substitute tutor could not correct arrival';
        SELECT * INTO STRICT original FROM attendance_records
        WHERE session_id = target AND student_id = child;
        ASSERT original.notes = 'Corrected arrival'
           AND original.status = CASE WHEN target = main_session THEN 'late' ELSE 'present' END;
        BEGIN
            UPDATE attendance_records SET status = 'absent'
            WHERE session_id = target AND student_id = child;
            RAISE EXCEPTION 'tutor marked dismissed child absent';
        EXCEPTION WHEN check_violation THEN NULL;
        END;
        BEGIN
            PERFORM clear_attendance(target, child, 'dismissal-clear');
            RAISE EXCEPTION 'tutor cleared a dismissed child';
        EXCEPTION WHEN check_violation THEN NULL;
        END;
        ASSERT EXISTS (SELECT FROM attendance_records a WHERE a = original),
               'rejected tutor write changed attendance';
    END LOOP;

    SELECT * INTO STRICT original FROM attendance_records
    WHERE session_id = main_session AND student_id = child;
    FOREACH attempted_status IN ARRAY ARRAY['absent', NULL] LOOP
        BEGIN
            PERFORM sync_attendance(jsonb_build_array(
                jsonb_build_object('session_id', main_session, 'student_id', peer,
                                   'status', NULL, 'client_mutation_id', 'dismissal-first'),
                jsonb_build_object('session_id', main_session, 'student_id', child,
                                   'status', attempted_status, 'observed_marked_at', original.marked_at,
                                   'client_mutation_id', 'dismissal-second')
            ));
            RAISE EXCEPTION 'offline batch accepted a conflicting dismissal write';
        EXCEPTION WHEN check_violation THEN NULL;
        END;
        ASSERT EXISTS (SELECT FROM attendance_records a WHERE a = original),
               'offline batch changed dismissed attendance';
        ASSERT EXISTS (SELECT FROM attendance_records WHERE session_id = main_session
                       AND student_id = peer AND status = 'absent'),
               'offline batch leaked the preceding clear';
    END LOOP;
    RESET ROLE;
    ASSERT NOT EXISTS (SELECT FROM attendance_mutation_receipts
                       WHERE student_id IN (child, peer)),
           'rejected writes leaked a mutation receipt';

    PERFORM set_config('request.jwt.claim.sub', admin_id::TEXT, TRUE);
    UPDATE dismissals SET dismissed_at = NULL, safely_home_at = NULL, confirmed_by = NULL
    WHERE id = departure;
    PERFORM clear_attendance(main_session, child, 'dismissal-clear');
    ASSERT NOT EXISTS (SELECT FROM attendance_records WHERE session_id = main_session
                       AND student_id = child), 'clear after undo failed';
    BEGIN
        UPDATE dismissals SET dismissed_at = NOW() WHERE id = departure;
        RAISE EXCEPTION 'reactivated dismissal without attendance';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    DELETE FROM dismissals WHERE session_id = cover_session AND student_id = child;
    UPDATE attendance_records SET status = 'absent'
    WHERE session_id = cover_session AND student_id = child;
    ASSERT FOUND, 'absence after dismissal deletion failed';
    RAISE NOTICE 'dismissal_integrity_test: all assertions passed';
END;
$$;

ROLLBACK;
