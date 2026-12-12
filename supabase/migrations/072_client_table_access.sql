BEGIN;

-- PostgREST updates every supplied column on conflict, including the keys.
GRANT SELECT ON public.profiles, public.student_results TO authenticated;
GRANT INSERT (student_id, subject, grade, updated_by),
      UPDATE (student_id, subject, grade, updated_by), DELETE
ON public.student_results TO authenticated;
GRANT INSERT (session_id, student_id, dismissed_at),
      UPDATE (session_id, student_id, dismissed_at), DELETE
ON public.dismissals TO authenticated;

CREATE POLICY "student_results: record the editor" ON public.student_results
    AS RESTRICTIVE FOR ALL TO authenticated
    USING (TRUE) WITH CHECK (updated_by = (SELECT auth.uid()));

CREATE FUNCTION public.bind_dismissal_actor()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND OLD.dismissed_at IS NOT NULL THEN
        IF (NEW.session_id, NEW.student_id) IS DISTINCT FROM (OLD.session_id, OLD.student_id) THEN
            RAISE EXCEPTION 'Undo dismissal before changing the student or session' USING ERRCODE = '23514';
        END IF;
        -- A retry, including one from another desk, must keep the original departure.
        NEW.dismissed_at := OLD.dismissed_at;
        NEW.dismissed_by := OLD.dismissed_by;
    ELSE
        NEW.dismissed_by := CASE WHEN NEW.dismissed_at IS NOT NULL THEN auth.uid() END;
    END IF;
    RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.bind_dismissal_actor() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER bind_dismissal_actor BEFORE INSERT OR UPDATE ON public.dismissals
    FOR EACH ROW WHEN (CURRENT_USER = 'authenticated')
    EXECUTE FUNCTION public.bind_dismissal_actor();

DO $$
BEGIN
    ASSERT (SELECT count(*) = 3 AND bool_and(relrowsecurity)
            FROM pg_class WHERE oid IN ('public.profiles'::regclass, 'public.student_results'::regclass,
                                        'public.dismissals'::regclass));
    ASSERT has_table_privilege('authenticated', 'public.profiles', 'SELECT');
    ASSERT has_table_privilege('authenticated', 'public.student_results', 'SELECT');
    ASSERT has_column_privilege('authenticated', 'public.student_results', 'grade', 'UPDATE');
    ASSERT has_column_privilege('authenticated', 'public.dismissals', 'dismissed_at', 'INSERT');
    ASSERT has_table_privilege('authenticated', 'public.dismissals', 'DELETE');
    ASSERT NOT has_function_privilege('authenticated', 'public.bind_dismissal_actor()', 'EXECUTE');
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
