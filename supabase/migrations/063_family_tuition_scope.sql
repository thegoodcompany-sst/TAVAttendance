BEGIN;

CREATE OR REPLACE FUNCTION public.get_parent_dismissals()
RETURNS TABLE (
    id UUID,
    student_id UUID,
    dismissed_at TIMESTAMPTZ,
    safely_home_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
    v_today_start TIMESTAMPTZ := (
        (NOW() AT TIME ZONE 'Asia/Singapore')::DATE::TIMESTAMP
        AT TIME ZONE 'Asia/Singapore'
    );
BEGIN
    IF NOT is_parent()
       OR NOT is_feature_enabled('parent_portal')
       OR NOT is_feature_enabled('push_notifications') THEN
        RAISE EXCEPTION 'not authorized' USING ERRCODE = '42501';
    END IF;

    RETURN QUERY
    SELECT d.id, d.student_id, d.dismissed_at, d.safely_home_at
    FROM dismissals d
    JOIN sessions s ON s.id = d.session_id
    JOIN classes c ON c.id = s.class_id
    WHERE c.is_study_space = FALSE
      AND d.dismissed_at >= v_today_start
      AND parent_owns_student(d.student_id)
    ORDER BY d.dismissed_at DESC;
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_safely_home(p_dismissal_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NOT is_parent()
       OR NOT is_feature_enabled('parent_portal')
       OR NOT is_feature_enabled('push_notifications') THEN
        RAISE EXCEPTION 'not authorized' USING ERRCODE = '42501';
    END IF;

    UPDATE dismissals d
    SET safely_home_at = NOW(),
        confirmed_by = auth.uid()
    FROM sessions s JOIN classes c ON c.id = s.class_id
    WHERE d.id = p_dismissal_id
      AND d.session_id = s.id
      AND c.is_study_space = FALSE
      AND d.safely_home_at IS NULL
      AND parent_owns_student(d.student_id);

    IF NOT FOUND THEN
        RAISE EXCEPTION 'dismissal not found, already confirmed, or not your child';
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.notify_parent_on_dismissal()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_secret TEXT;
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM sessions s
        JOIN classes c ON c.id = s.class_id
        WHERE s.id = NEW.session_id AND c.is_study_space = FALSE
    ) THEN
        RETURN NEW;
    END IF;

    SELECT decrypted_secret INTO v_secret
    FROM vault.decrypted_secrets
    WHERE name = 'notify_parent_invoke_secret';

    IF v_secret IS NULL OR char_length(v_secret) NOT BETWEEN 32 AND 512 THEN
        RAISE WARNING 'notify_parent_on_dismissal invocation secret is missing or invalid';
        RETURN NEW;
    END IF;

    PERFORM net.http_post(
        url     := 'https://zgikcbsxzjgbigywxbbj.supabase.co/functions/v1/notify-parent',
        headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'X-Notify-Secret', v_secret
        ),
        body    := jsonb_build_object(
            'student_id', NEW.student_id,
            'status', 'dismissed',
            'session_id', NEW.session_id,
            'dismissal_id', NEW.id
        ),
        timeout_milliseconds := 30000
    );
    RETURN NEW;
EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'notify_parent_on_dismissal failed';
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.export_student_personal_data(p_student_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    result JSONB;
    card_table REGCLASS := to_regclass('public.nfc_tag_bindings');
BEGIN
    IF is_admin() IS NOT TRUE THEN RAISE EXCEPTION 'not authorized'; END IF;
    SELECT jsonb_build_object(
        'student',         (SELECT to_jsonb(s) FROM students s WHERE s.id = p_student_id),
        'enrollments',     (SELECT COALESCE(jsonb_agg(to_jsonb(e)), '[]')
                            FROM enrollments e
                            JOIN classes c ON c.id = e.class_id
                            WHERE e.student_id = p_student_id AND c.is_study_space = FALSE),
        'attendance',      (SELECT COALESCE(jsonb_agg(to_jsonb(a)), '[]')
                            FROM attendance_records a
                            JOIN sessions se ON se.id = a.session_id
                            JOIN classes c ON c.id = se.class_id
                            WHERE a.student_id = p_student_id AND c.is_study_space = FALSE),
        'parents',         (SELECT COALESCE(jsonb_agg(jsonb_build_object('parent', to_jsonb(p), 'link', to_jsonb(l))), '[]') FROM parent_student_links l JOIN profiles p ON p.id = l.parent_id WHERE l.student_id = p_student_id),
        'consent',         (SELECT COALESCE(jsonb_agg(to_jsonb(c)), '[]') FROM consent_records c WHERE c.student_id = p_student_id),
        'result_slips',    (SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]') FROM result_slips r WHERE r.student_id = p_student_id),
        'student_results', (SELECT COALESCE(jsonb_agg(to_jsonb(sr)), '[]') FROM student_results sr WHERE sr.student_id = p_student_id),
        'dismissals',      (SELECT COALESCE(jsonb_agg(to_jsonb(d)), '[]')
                            FROM dismissals d
                            JOIN sessions s ON s.id = d.session_id
                            JOIN classes c ON c.id = s.class_id
                            WHERE d.student_id = p_student_id AND c.is_study_space = FALSE),
        'awards',          (SELECT COALESCE(jsonb_agg(to_jsonb(w)), '[]') FROM awards w WHERE w.student_id = p_student_id),
        'generated_at',    NOW()
    ) INTO result;
    -- 059 is independent. Defer planning until the optional card table exists.
    IF card_table IS NOT NULL THEN
        EXECUTE format($cards$
            SELECT $1 || jsonb_build_object('nfc_cards', COALESCE(jsonb_agg(jsonb_build_object(
                'chip_uid_suffix', RIGHT(b.chip_uid, 4),
                'issued_at', b.issued_at,
                'revoked_at', b.revoked_at
            )), '[]'))
            FROM %s b
            WHERE b.student_id = $2
        $cards$, card_table) INTO result USING result, p_student_id;
    END IF;

    INSERT INTO data_disclosures (student_id, disclosed_to, disclosure_type, disclosed_by, detail)
    VALUES (p_student_id, 'Subject access request', 'subject_access_export', auth.uid(),
            jsonb_build_object('via', 'export_student_personal_data'));
    RETURN result;
END;
$$;

DO $$
DECLARE
    rpc REGPROCEDURE;
BEGIN
    FOREACH rpc IN ARRAY ARRAY[
        'public.get_parent_dismissals()'::REGPROCEDURE,
        'public.mark_safely_home(uuid)'::REGPROCEDURE,
        'public.notify_parent_on_dismissal()'::REGPROCEDURE,
        'public.export_student_personal_data(uuid)'::REGPROCEDURE
    ] LOOP
        ASSERT (SELECT prosecdef AND prosrc LIKE '%c.is_study_space = FALSE%' FROM pg_proc WHERE oid = rpc);
        ASSERT NOT has_function_privilege('anon', rpc, 'EXECUTE');
        ASSERT has_function_privilege('authenticated', rpc, 'EXECUTE') =
               (rpc <> 'public.notify_parent_on_dismissal()'::REGPROCEDURE);
    END LOOP;
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
