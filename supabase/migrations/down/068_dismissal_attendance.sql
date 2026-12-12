BEGIN;
DROP TRIGGER check_reassigned_attendance ON public.attendance_records;
DROP TRIGGER check_attendance_dismissal ON public.attendance_records;
DROP TRIGGER check_dismissal_attendance ON public.dismissals;
DROP FUNCTION public.check_attendance_dismissal();
DROP FUNCTION public.check_dismissal_attendance();
NOTIFY pgrst, 'reload schema';
COMMIT;
