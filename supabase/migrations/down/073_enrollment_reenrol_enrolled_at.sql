-- Reverse of 073_enrollment_reenrol_enrolled_at.sql.
-- Drops the re-enrolment stamp; enrolled_at reverts to its pre-073 behaviour
-- (DEFAULT NOW() on insert, unchanged on a re-enrolment).

BEGIN;

DROP TRIGGER IF EXISTS trg_stamp_enrollment_reenrolled ON public.enrollments;
DROP FUNCTION IF EXISTS public.stamp_enrollment_reenrolled();

NOTIFY pgrst, 'reload schema';

COMMIT;
