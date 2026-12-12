BEGIN;

DROP FUNCTION public.apply_kiosk_attendance(UUID, JSONB, TEXT, BOOLEAN);
DROP FUNCTION public.get_kiosk_roster();

DO $$
BEGIN
    ASSERT to_regprocedure('public.apply_kiosk_attendance(uuid,jsonb,text,boolean)') IS NULL;
    ASSERT to_regprocedure('public.get_kiosk_roster()') IS NULL;
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
