BEGIN;
DROP FUNCTION public.prepare_kiosk_roster();
DROP FUNCTION public.prepare_kiosk_classes();
NOTIFY pgrst, 'reload schema';
COMMIT;
