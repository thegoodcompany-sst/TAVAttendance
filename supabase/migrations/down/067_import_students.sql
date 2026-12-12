BEGIN;
DROP FUNCTION public.import_students_with_consent(JSONB);
NOTIFY pgrst, 'reload schema';
COMMIT;
