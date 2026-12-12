-- 073_enrollment_reenrol_enrolled_at.sql
-- A re-enrolment restarts the enrollment window. Without this stamp the row
-- keeps its original enrolled_at, so student_is_enrolled_for_session() and
-- every summary built on it count the months between the unenrolment and the
-- return as enrolled time: the student is backdated into an attendance gap.
-- The trigger owns only the FALSE -> TRUE flip, mirroring
-- stamp_enrollment_unenrolled (011); every other update to enrolled_at stays
-- as writable as it is today, so administrative corrections still apply.

BEGIN;

CREATE OR REPLACE FUNCTION public.stamp_enrollment_reenrolled()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NEW.is_active = TRUE AND OLD.is_active = FALSE THEN
        NEW.enrolled_at := NOW();
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_stamp_enrollment_reenrolled ON public.enrollments;
CREATE TRIGGER trg_stamp_enrollment_reenrolled
    BEFORE UPDATE ON public.enrollments FOR EACH ROW
    EXECUTE FUNCTION public.stamp_enrollment_reenrolled();

DO $$
BEGIN
    ASSERT (SELECT EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND p.proname = 'stamp_enrollment_reenrolled')),
           'stamp_enrollment_reenrolled missing';
    ASSERT (SELECT EXISTS (SELECT FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relname = 'enrollments'
              AND t.tgname = 'trg_stamp_enrollment_reenrolled' AND NOT t.tgisinternal)),
           'trg_stamp_enrollment_reenrolled missing';
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;
