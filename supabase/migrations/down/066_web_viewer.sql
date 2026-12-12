BEGIN;
DROP FUNCTION public.get_web_viewer();
NOTIFY pgrst, 'reload schema';
COMMIT;
