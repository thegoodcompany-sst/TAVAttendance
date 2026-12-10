-- Behaviour checks for migration 063 (enrolled_at on re-enrolment).
-- Plain SQL + ASSERT, one transaction, ROLLBACK at the end — safe on any env.
--
-- Run: psql "$DB_URL" -v ON_ERROR_STOP=1 \
--        -f supabase/tests/enrollment_reenrol_test.sql
-- Success = "enrollment_reenrol_test: all assertions passed"; any failure aborts.
BEGIN;

CREATE FUNCTION pg_temp.as_user(p_user UUID)
RETURNS VOID LANGUAGE SQL AS $$
    SELECT set_config('request.jwt.claim.sub', p_user::TEXT, TRUE),
           set_config('request.jwt.claim.role', 'authenticated', TRUE);
$$;

INSERT INTO auth.users (
    id, email, encrypted_password, email_confirmed_at, role, aud,
    raw_user_meta_data, created_at, updated_at
) VALUES (
    '63000000-0000-0000-0000-000000000001', 'reenrol-063@tava.dev',
    crypt('test', gen_salt('bf')), NOW(), 'authenticated', 'authenticated',
    '{"full_name":"Re-enrol Admin","role":"admin"}', NOW(), NOW()
);
UPDATE profiles SET role = 'admin' WHERE id = '63000000-0000-0000-0000-000000000001';
SELECT pg_temp.as_user('63000000-0000-0000-0000-000000000001');

INSERT INTO classes (id, name)
VALUES ('63000000-0000-0000-0000-000000000001', 'enrollment re-enrol test class');
INSERT INTO students (id, full_name) VALUES
    ('63000000-0000-0000-0000-000000000010', 'reenrolled student'),
    ('63000000-0000-0000-0000-000000000011', 'still enrolled student');

-- Both started 60 days ago; one left and came back.
INSERT INTO enrollments (student_id, class_id, enrolled_at, is_active) VALUES
    ('63000000-0000-0000-0000-000000000010', '63000000-0000-0000-0000-000000000001',
     NOW() - INTERVAL '60 days', TRUE),
    ('63000000-0000-0000-0000-000000000011', '63000000-0000-0000-0000-000000000001',
     NOW() - INTERVAL '60 days', TRUE);

-- REL-1: re-enrolling restarts the enrollment window instead of keeping the
-- original started date, which would backdate the student into the gap.
DO $$
DECLARE
    v_before TIMESTAMPTZ;
    v_after  TIMESTAMPTZ;
BEGIN
    UPDATE enrollments SET is_active = FALSE
    WHERE student_id = '63000000-0000-0000-0000-000000000010';
    ASSERT (SELECT unenrolled_at IS NOT NULL FROM enrollments
            WHERE student_id = '63000000-0000-0000-0000-000000000010'),
           'unenrolment did not stamp unenrolled_at (011 regression)';

    -- Re-enrol with the stale started date, as an unaware client would.
    UPDATE enrollments
    SET is_active = TRUE, enrolled_at = NOW() - INTERVAL '60 days'
    WHERE student_id = '63000000-0000-0000-0000-000000000010';

    SELECT enrolled_at INTO v_after FROM enrollments
    WHERE student_id = '63000000-0000-0000-0000-000000000010';
    ASSERT v_after > NOW() - INTERVAL '1 minute',
           're-enrol did not stamp enrolled_at (got ' || v_after || ')';
    ASSERT (SELECT unenrolled_at IS NULL FROM enrollments
            WHERE student_id = '63000000-0000-0000-0000-000000000010'),
           're-enrol did not clear unenrolled_at';

    -- An unaffected enrollment keeps its original window.
    SELECT enrolled_at INTO v_before FROM enrollments
    WHERE student_id = '63000000-0000-0000-0000-000000000011';
    ASSERT v_before = NOW() - INTERVAL '60 days',
           'unrelated enrollment date changed';

    -- The trigger only owns the flip. A plain update of an active row keeps
    -- whatever the caller writes, so administrative corrections (and the role
    -- regression fixtures that back-date a roster) keep working.
    UPDATE enrollments SET is_active = TRUE, enrolled_at = NOW() - INTERVAL '90 days'
    WHERE student_id = '63000000-0000-0000-0000-000000000011';
    ASSERT (SELECT enrolled_at = NOW() - INTERVAL '90 days' FROM enrollments
            WHERE student_id = '63000000-0000-0000-0000-000000000011'),
           'a non-flip correction to enrolled_at was overridden';
END $$;

-- At the data seam: the gap days are no longer counted as enrolled time.
DO $$
DECLARE
    v_gap_day DATE := (NOW() AT TIME ZONE 'Asia/Singapore')::DATE - 30;
BEGIN
    PERFORM set_config('app.session_create_write', 'on', TRUE);
    INSERT INTO sessions (id, class_id, session_date)
    VALUES ('63000000-0000-0000-0000-000000000021', '63000000-0000-0000-0000-000000000001',
            (NOW() AT TIME ZONE 'Asia/Singapore')::DATE);
    PERFORM set_config('app.session_create_write', 'off', TRUE);
    PERFORM set_config('app.retrospective_session_create', 'on', TRUE);
    INSERT INTO sessions (id, class_id, session_date)
    VALUES ('63000000-0000-0000-0000-000000000020', '63000000-0000-0000-0000-000000000001', v_gap_day);
    PERFORM set_config('app.retrospective_session_create', 'off', TRUE);

    ASSERT NOT student_is_enrolled_for_session(
        '63000000-0000-0000-0000-000000000020', '63000000-0000-0000-0000-000000000010'),
        're-enrolled student still counts as enrolled inside the attendance gap';
    ASSERT student_is_enrolled_for_session(
        '63000000-0000-0000-0000-000000000021', '63000000-0000-0000-0000-000000000010'),
        're-enrolled student is not enrolled after returning';
END $$;

DO $$ BEGIN RAISE NOTICE 'enrollment_reenrol_test: all assertions passed'; END $$;
ROLLBACK;
