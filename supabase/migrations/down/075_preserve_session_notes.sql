BEGIN;

-- Revert the editor only. Keep the authenticated-only grant on either Postgres bootstrap.
CREATE OR REPLACE FUNCTION public.update_retrospective_session(
    session_id UUID,
    topic TEXT DEFAULT NULL,
    notes TEXT DEFAULT NULL,
    sub_tutor_id UUID DEFAULT NULL
)
RETURNS sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_session sessions%ROWTYPE;
    v_is_study_space BOOLEAN;
    v_today DATE := (NOW() AT TIME ZONE 'Asia/Singapore')::DATE;
BEGIN
    IF NOT is_feature_enabled('retrospective_sessions') THEN
        RAISE EXCEPTION 'retrospective sessions are disabled';
    END IF;

    SELECT s.* INTO v_session
    FROM sessions s
    WHERE s.id = update_retrospective_session.session_id;
    SELECT c.is_study_space INTO v_is_study_space
    FROM classes c WHERE c.id = v_session.class_id;
    IF NOT FOUND OR v_is_study_space OR v_session.session_date >= v_today THEN
        RAISE EXCEPTION 'session is not eligible for retrospective editing';
    END IF;
    IF NOT (
        is_admin()
        OR (is_tutor() AND tutor_owns_class(v_session.class_id))
    ) THEN
        RAISE EXCEPTION 'not authorized';
    END IF;
    IF notes IS NOT NULL AND BTRIM(notes) <> ''
       AND NOT is_feature_enabled('session_notes') THEN
        RAISE EXCEPTION 'session notes are disabled';
    END IF;
    IF sub_tutor_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM profiles p
        WHERE p.id = sub_tutor_id AND p.role = 'tutor'
    ) THEN
        RAISE EXCEPTION 'invalid substitute tutor';
    END IF;

    PERFORM set_config('app.retrospective_session_update', 'on', TRUE);
    PERFORM set_config('app.session_note_write', 'on', TRUE);
    UPDATE sessions s
    SET topic = NULLIF(BTRIM(update_retrospective_session.topic), ''),
        notes = NULLIF(BTRIM(update_retrospective_session.notes), ''),
        sub_tutor_id = update_retrospective_session.sub_tutor_id
    WHERE s.id = update_retrospective_session.session_id
    RETURNING s.* INTO v_session;
    PERFORM set_config('app.session_note_write', 'off', TRUE);
    PERFORM set_config('app.retrospective_session_update', 'off', TRUE);

    RETURN v_session;
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
