BEGIN;
DROP FUNCTION public.get_staff_dashboard(DATE);
NOTIFY pgrst, 'reload schema';
COMMIT;
