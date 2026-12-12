BEGIN;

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
    v_write_notes BOOLEAN;
    v_topic TEXT := NULLIF(BTRIM(topic), '');
    v_notes TEXT := NULLIF(BTRIM(notes), '');
BEGIN
    IF is_feature_enabled('retrospective_sessions') IS NOT TRUE THEN
        RAISE EXCEPTION 'retrospective sessions are disabled';
    END IF;

    SELECT s.* INTO v_session
    FROM sessions s JOIN classes c ON c.id = s.class_id
    WHERE s.id = update_retrospective_session.session_id
      AND NOT c.is_study_space
      AND s.session_date < (NOW() AT TIME ZONE 'Asia/Singapore')::DATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'session is not eligible for retrospective editing';
    END IF;
    IF auth.uid() IS NULL
       OR (is_admin() OR (is_tutor() AND tutor_owns_class(v_session.class_id))) IS NOT TRUE THEN
        RAISE EXCEPTION 'not authorized' USING ERRCODE = '42501';
    END IF;

    v_write_notes := is_feature_enabled('session_notes') IS TRUE;
    IF NOT v_write_notes AND v_notes IS NOT NULL THEN
        RAISE EXCEPTION 'session notes are disabled';
    END IF;
    IF sub_tutor_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM profiles p
        WHERE p.id = update_retrospective_session.sub_tutor_id AND p.role = 'tutor'
    ) THEN
        RAISE EXCEPTION 'invalid substitute tutor';
    END IF;

    PERFORM set_config('app.retrospective_session_update', 'on', TRUE);
    IF v_write_notes THEN
        PERFORM set_config('app.session_note_write', 'on', TRUE);
        UPDATE sessions s
        SET topic = v_topic, notes = v_notes, sub_tutor_id = update_retrospective_session.sub_tutor_id
        WHERE s.id = v_session.id
        RETURNING s.* INTO STRICT v_session;
        PERFORM set_config('app.session_note_write', 'off', TRUE);
    ELSE
        -- Both apps send null when the editor is hidden. Omit the column entirely
        -- so the UPDATE OF notes trigger cannot reject an unrelated topic edit.
        UPDATE sessions s
        SET topic = v_topic, sub_tutor_id = update_retrospective_session.sub_tutor_id
        WHERE s.id = v_session.id
        RETURNING s.* INTO STRICT v_session;
        v_session.notes := NULL;
    END IF;
    PERFORM set_config('app.retrospective_session_update', 'off', TRUE);
    RETURN v_session;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.update_retrospective_session(UUID, TEXT, TEXT, UUID)
    FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.update_retrospective_session(UUID, TEXT, TEXT, UUID)
    TO authenticated;

DO $$
DECLARE
    editor CONSTANT REGPROCEDURE := 'public.update_retrospective_session(uuid,text,text,uuid)'::REGPROCEDURE;
BEGIN
    ASSERT has_function_privilege('authenticated', editor, 'EXECUTE');
    ASSERT NOT has_function_privilege('anon', editor, 'EXECUTE');
    ASSERT NOT has_function_privilege('service_role', editor, 'EXECUTE');
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
