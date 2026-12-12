BEGIN;
SET LOCAL plpgsql.check_asserts = on;

DO $$
DECLARE
    staff UUID := gen_random_uuid();
    teacher UUID := gen_random_uuid();
    family UUID := gen_random_uuid();
    actor UUID;
    expected JSONB;
    viewer JSONB;
BEGIN
    INSERT INTO auth.users(id, email, role, aud)
    SELECT id, id::TEXT || '@example.invalid', 'authenticated', 'authenticated'
    FROM unnest(ARRAY[staff, teacher, family]) AS u(id);
    UPDATE profiles SET role = 'admin', full_name = 'Staff' WHERE id = staff;
    UPDATE profiles SET role = 'tutor', full_name = 'Teacher' WHERE id = teacher;
    UPDATE profiles SET role = 'parent', full_name = 'Family' WHERE id = family;
    UPDATE feature_flags SET enabled = (key = 'session_notes');
    UPDATE security_principals SET user_id = staff WHERE capability = 'superadmin';
    IF NOT FOUND THEN
        INSERT INTO security_principals(capability, user_id) VALUES ('superadmin', staff);
    END IF;

    SET LOCAL ROLE anon;
    BEGIN
        PERFORM public.get_web_viewer();
        RAISE EXCEPTION 'anonymous viewer read';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claim.role', 'authenticated', TRUE);
    PERFORM set_config('request.jwt.claims', '{}', TRUE);
    FOREACH actor IN ARRAY ARRAY[staff, teacher, family, gen_random_uuid(), NULL] LOOP
        PERFORM set_config('request.jwt.claim.sub', coalesce(actor::TEXT, ''), TRUE);
        viewer := public.get_web_viewer();
        ASSERT (SELECT count(*) FROM profiles WHERE id IN (staff, teacher, family)) =
            CASE WHEN actor = staff THEN 3 WHEN actor IN (teacher, family) THEN 1 ELSE 0 END,
            'profile reads must stay scoped to the caller or admin';
        IF actor IS NULL OR actor NOT IN (staff, teacher, family) THEN
            ASSERT viewer IS NULL;
        ELSE
            expected := jsonb_build_object(
                'id', actor,
                'role', CASE actor WHEN staff THEN 'admin' WHEN teacher THEN 'tutor' ELSE 'parent' END,
                'full_name', CASE actor WHEN staff THEN 'Staff' WHEN teacher THEN 'Teacher' ELSE 'Family' END,
                'superadmin', actor = staff,
                'enabled_flags', ARRAY['session_notes']
            );
            ASSERT viewer = expected, 'viewer scope, fields or permissions changed';
        END IF;
    END LOOP;
    RESET ROLE;
    UPDATE feature_flags SET enabled = FALSE WHERE key = 'session_notes';
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claim.sub', teacher::TEXT, TRUE);
    ASSERT public.get_web_viewer()->'enabled_flags' = '[]'::JSONB;
END;
$$;

ROLLBACK;
\echo 'web_viewer_test: all assertions passed'
