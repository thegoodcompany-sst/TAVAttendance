BEGIN;
DROP FUNCTION public.get_health_metrics(DATE, TIMESTAMPTZ);
NOTIFY pgrst, 'reload schema';
COMMIT;
