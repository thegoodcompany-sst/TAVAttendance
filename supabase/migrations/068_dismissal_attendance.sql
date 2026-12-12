BEGIN;

-- Lock only this child's attendance. A concurrent correction must finish
-- before dismissal is accepted, or see the dismissal when it checks below.
CREATE FUNCTION public.check_dismissal_attendance()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    PERFORM 1 FROM public.attendance_records a
    WHERE a.session_id = NEW.session_id AND a.student_id = NEW.student_id
      AND a.status IN ('present', 'late')
    FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Record attendance before dismissal' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;

-- A tutor can correct a mark but cannot read the dismissal table. Use a
-- fresh snapshot after acquiring the attendance tuple lock, without taking
-- a second lock in the opposite order on the dismissal itself.
CREATE FUNCTION public.check_attendance_dismissal()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF TG_OP <> 'INSERT' AND (
        TG_OP = 'DELETE' OR OLD.session_id IS DISTINCT FROM NEW.session_id
        OR OLD.student_id IS DISTINCT FROM NEW.student_id
    ) THEN
        IF EXISTS (SELECT FROM public.dismissals
                   WHERE session_id = OLD.session_id AND student_id = OLD.student_id
                     AND dismissed_at IS NOT NULL) THEN
            RAISE EXCEPTION 'Undo dismissal before clearing attendance' USING ERRCODE = '23514', DETAIL = 'TA003';
        END IF;
    END IF;
    IF TG_OP <> 'DELETE' AND NEW.status = 'absent' THEN
        IF EXISTS (SELECT FROM public.dismissals
                   WHERE session_id = NEW.session_id AND student_id = NEW.student_id
                     AND dismissed_at IS NOT NULL) THEN
            RAISE EXCEPTION 'Undo dismissal before marking absent' USING ERRCODE = '23514', DETAIL = 'TA003';
        END IF;
    END IF;
    RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.check_dismissal_attendance(), public.check_attendance_dismissal()
    FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER check_dismissal_attendance
    AFTER INSERT OR UPDATE OF session_id, student_id, dismissed_at ON public.dismissals
    FOR EACH ROW WHEN (NEW.dismissed_at IS NOT NULL)
    EXECUTE FUNCTION public.check_dismissal_attendance();

CREATE TRIGGER check_attendance_dismissal
    AFTER INSERT OR DELETE OR UPDATE OF status ON public.attendance_records
    FOR EACH ROW EXECUTE FUNCTION public.check_attendance_dismissal();

-- Anonymisation rotates attendance IDs before removing the child's
-- dismissals in the same transaction. Check the old pair at commit.
CREATE CONSTRAINT TRIGGER check_reassigned_attendance
    AFTER UPDATE OF session_id, student_id ON public.attendance_records
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
    WHEN (OLD.session_id IS DISTINCT FROM NEW.session_id OR OLD.student_id IS DISTINCT FROM NEW.student_id)
    EXECUTE FUNCTION public.check_attendance_dismissal();

DO $$
BEGIN
    ASSERT EXISTS (SELECT FROM pg_trigger WHERE tgrelid = 'public.dismissals'::REGCLASS
        AND tgfoid = 'public.check_dismissal_attendance()'::REGPROCEDURE AND tgenabled = 'O');
    ASSERT (SELECT count(*) = 2 AND bool_or(tginitdeferred) FROM pg_trigger
        WHERE tgrelid = 'public.attendance_records'::REGCLASS
        AND tgfoid = 'public.check_attendance_dismissal()'::REGPROCEDURE AND tgenabled = 'O');
    ASSERT NOT has_function_privilege('authenticated', 'public.check_attendance_dismissal()', 'EXECUTE');
END;
$$;
NOTIFY pgrst, 'reload schema';
COMMIT;
