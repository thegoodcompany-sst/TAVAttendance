BEGIN;
SET LOCAL plpgsql.check_asserts = on;

DO $$
BEGIN
    ASSERT (
        SELECT COALESCE('security_invoker=true' = ANY (reloptions), FALSE)
        FROM pg_class WHERE oid = 'public.attendance_summary'::regclass
    ), 'attendance_summary must use security_invoker';
END;
$$;

UPDATE feature_flags SET enabled = TRUE
WHERE key IN ('parent_portal', 'push_notifications', 'study_space_tracking');
INSERT INTO classes (id, name, is_study_space) VALUES
    ('63000000-0000-0000-0000-000000000001', 'Regular', FALSE),
    ('63000000-0000-0000-0000-000000000002', 'Internal', TRUE);
INSERT INTO students (id, full_name) VALUES
    ('63000000-0000-0000-0000-000000000003', 'Mixed attendance fixture'),
    ('63000000-0000-0000-0000-000000000004', 'Unlinked fixture');
INSERT INTO parent_student_links (student_id, parent_id) VALUES
    ('63000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000003');
DO $$
BEGIN
    IF to_regclass('public.nfc_tag_bindings') IS NOT NULL THEN
        INSERT INTO nfc_tag_bindings (student_id, chip_uid)
        VALUES ('63000000-0000-0000-0000-000000000003', '06ABCDEF1234');
    END IF;
END;
$$;
INSERT INTO enrollments (student_id, class_id, enrolled_at)
SELECT '63000000-0000-0000-0000-000000000003', c.id, NOW() - INTERVAL '1 day'
FROM classes c WHERE c.id IN (
    '63000000-0000-0000-0000-000000000001', '63000000-0000-0000-0000-000000000002'
);
INSERT INTO enrollments (student_id, class_id, enrolled_at) VALUES
    ('63000000-0000-0000-0000-000000000004', '63000000-0000-0000-0000-000000000001', NOW() - INTERVAL '1 day');
INSERT INTO sessions (id, class_id, session_date) VALUES
    ('63000000-0000-0000-0000-000000000005', '63000000-0000-0000-0000-000000000001',
     (NOW() AT TIME ZONE 'Asia/Singapore')::DATE),
    ('63000000-0000-0000-0000-000000000006', '63000000-0000-0000-0000-000000000002',
     (NOW() AT TIME ZONE 'Asia/Singapore')::DATE);

SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', TRUE);
SELECT set_config('request.jwt.claim.role', 'authenticated', TRUE);
INSERT INTO attendance_records (session_id, student_id, status, client_mutation_id) VALUES
    ('63000000-0000-0000-0000-000000000005', '63000000-0000-0000-0000-000000000004', 'present', 'scope-other'),
    ('63000000-0000-0000-0000-000000000005', '63000000-0000-0000-0000-000000000003', 'present', 'scope-normal'),
    ('63000000-0000-0000-0000-000000000006', '63000000-0000-0000-0000-000000000003', 'present', 'scope-internal');
INSERT INTO dismissals (id, session_id, student_id, dismissed_at) VALUES
    ('63000000-0000-0000-0000-000000000007', '63000000-0000-0000-0000-000000000005',
     '63000000-0000-0000-0000-000000000003', NOW()),
    ('63000000-0000-0000-0000-000000000008', '63000000-0000-0000-0000-000000000006',
     '63000000-0000-0000-0000-000000000003', NOW()),
    ('63000000-0000-0000-0000-000000000010', '63000000-0000-0000-0000-000000000005',
     '63000000-0000-0000-0000-000000000004', NOW());
-- Historical rows without a session predate the attendance check.
ALTER TABLE dismissals DISABLE TRIGGER check_dismissal_attendance;
INSERT INTO dismissals (id, session_id, student_id, dismissed_at) VALUES
    ('63000000-0000-0000-0000-000000000009', NULL, '63000000-0000-0000-0000-000000000003', NOW());
ALTER TABLE dismissals ENABLE TRIGGER check_dismissal_attendance;

SET LOCAL ROLE authenticated;
DO $$
DECLARE
    child CONSTANT UUID := '63000000-0000-0000-0000-000000000003';
    bundle JSONB;
BEGIN
    ASSERT (SELECT COUNT(*) = 2 FROM attendance_records WHERE student_id = child);
    ASSERT (SELECT COUNT(*) = 1 AND BOOL_AND(class_id = '63000000-0000-0000-0000-000000000001')
            FROM attendance_summary WHERE student_id = child), 'internal class in staff summary';
    bundle := export_student_personal_data(child);
    ASSERT jsonb_array_length(bundle->'attendance') = 1
       AND bundle #>> '{attendance,0,session_id}' = '63000000-0000-0000-0000-000000000005',
       'export included internal attendance';
    ASSERT jsonb_array_length(bundle->'enrollments') = 1
       AND bundle #>> '{enrollments,0,class_id}' = '63000000-0000-0000-0000-000000000001',
       'export included internal enrollments';
    ASSERT jsonb_array_length(bundle->'dismissals') = 1
       AND bundle #>> '{dismissals,0,id}' = '63000000-0000-0000-0000-000000000007',
       'export included internal or unclassified dismissals';
    ASSERT (bundle ? 'nfc_cards') = (to_regclass('public.nfc_tag_bindings') IS NOT NULL),
       'export changed the optional NFC section';
    IF bundle ? 'nfc_cards' THEN
        ASSERT bundle #>> '{nfc_cards,0,chip_uid_suffix}' = '1234'
           AND bundle::TEXT NOT LIKE '%06ABCDEF1234%', 'export must disclose only the chip suffix';
    END IF;
END;
$$;

SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000003', TRUE);
DO $$
DECLARE
    child CONSTANT UUID := '63000000-0000-0000-0000-000000000003';
    denied UUID;
BEGIN
    ASSERT (SELECT COUNT(*) = 1 AND BOOL_AND(class_id = '63000000-0000-0000-0000-000000000001')
            FROM get_parent_attendance_summary(child)), 'internal class in parent summary';
    ASSERT (SELECT COUNT(*) = 1 AND BOOL_AND(session #>> '{class,name}' = 'Regular')
            FROM get_parent_attendance_history(child, 100, NULL)), 'internal class in parent history';
    ASSERT (SELECT COUNT(*) = 1 AND BOOL_AND(id = '63000000-0000-0000-0000-000000000007')
            FROM get_parent_dismissals() WHERE student_id = child), 'internal or unclassified dismissal visible';
    ASSERT NOT EXISTS (SELECT 1 FROM get_parent_dismissals()
                       WHERE student_id = '63000000-0000-0000-0000-000000000004'), 'unlinked child visible';
    FOREACH denied IN ARRAY ARRAY[
        '63000000-0000-0000-0000-000000000008'::UUID,
        '63000000-0000-0000-0000-000000000009'::UUID,
        '63000000-0000-0000-0000-000000000010'::UUID
    ] LOOP
        BEGIN
            PERFORM mark_safely_home(denied);
            ASSERT FALSE, 'internal, unclassified or unlinked dismissal confirmed';
        EXCEPTION WHEN raise_exception THEN
            ASSERT SQLERRM = 'dismissal not found, already confirmed, or not your child';
        END;
    END LOOP;
    PERFORM mark_safely_home('63000000-0000-0000-0000-000000000007');
END;
$$;

RESET ROLE;
DO $$
BEGIN
    ASSERT (SELECT COUNT(*) = 1 AND BOOL_AND(id = '63000000-0000-0000-0000-000000000007')
            FROM dismissals WHERE student_id IN (
                '63000000-0000-0000-0000-000000000003', '63000000-0000-0000-0000-000000000004'
            ) AND safely_home_at IS NOT NULL), 'unexpected confirmation state';
    RAISE NOTICE 'study_space_exclusion_contract_test: all assertions passed';
END;
$$;
ROLLBACK;
