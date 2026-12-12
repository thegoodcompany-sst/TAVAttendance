BEGIN;
DROP FUNCTION public.get_attendance_trends(DATE, INTEGER, BOOLEAN);
NOTIFY pgrst, 'reload schema';
COMMIT;
