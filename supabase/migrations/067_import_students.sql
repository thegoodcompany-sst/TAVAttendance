BEGIN;

CREATE FUNCTION public.import_students_with_consent(p_rows JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
    today CONSTANT DATE := (NOW() AT TIME ZONE 'Asia/Singapore')::DATE;
    item JSONB;
    dob DATE;
    student public.students;
    results JSONB[] := '{}';
BEGIN
    IF auth.uid() IS NULL OR public.is_admin() IS NOT TRUE THEN
        RAISE EXCEPTION 'not authorized' USING ERRCODE = '42501';
    END IF;
    IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'expected an array of students' USING ERRCODE = '22023';
    END IF;
    IF jsonb_array_length(p_rows) NOT BETWEEN 1 AND 100 THEN
        RAISE EXCEPTION 'expected 1 to 100 students' USING ERRCODE = '22023';
    END IF;

    FOR item IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
        IF jsonb_typeof(item->'full_name') IS DISTINCT FROM 'string'
           OR item->>'full_name' !~ '[^[:space:]]' THEN
            results := array_append(results, '{"error":"invalid_input"}'::JSONB);
            CONTINUE;
        END IF;
        IF EXISTS (
            SELECT FROM jsonb_each(item)
            WHERE key NOT IN ('full_name', 'date_of_birth', 'school', 'year_of_study', 'notes')
               OR jsonb_typeof(value) NOT IN ('string', 'null')
        ) THEN
            results := array_append(results, '{"error":"invalid_input"}'::JSONB);
            CONTINUE;
        END IF;

        dob := CASE
            WHEN item->>'date_of_birth' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
             AND pg_input_is_valid(item->>'date_of_birth', 'date')
            THEN (item->>'date_of_birth')::DATE
        END;
        IF item->>'date_of_birth' IS NOT NULL AND (dob IS NULL OR dob > today) THEN
            results := array_append(results, '{"error":"invalid_date"}'::JSONB);
            CONTINUE;
        END IF;

        -- The notes trigger raises the same SQLSTATE as a missing notice. Let
        -- unexpected exceptions abort the batch instead of treating them as bad rows.
        IF item->>'notes' ~* '\m[STFGM][0-9]{7}[A-Z]\M' THEN
            results := array_append(results, '{"error":"rejected"}'::JSONB);
            CONTINUE;
        END IF;
        BEGIN
            student := public.create_student_with_consent(
                item->>'full_name', dob, item->>'school', item->>'year_of_study',
                item->>'notes', p_source_note => 'bulk_import'
            );
            results := array_append(results, jsonb_build_object(
                'id', student.id, 'full_name', student.full_name,
                'date_of_birth', student.date_of_birth, 'school', student.school,
                'year_of_study', student.year_of_study, 'notes', student.notes
            ));
        EXCEPTION WHEN integrity_constraint_violation OR string_data_right_truncation THEN
            results := array_append(results, '{"error":"rejected"}'::JSONB);
        END;
    END LOOP;
    RETURN to_jsonb(results);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.import_students_with_consent(JSONB) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.import_students_with_consent(JSONB) TO authenticated;

DO $$
DECLARE
    importer CONSTANT REGPROCEDURE := 'public.import_students_with_consent(jsonb)'::REGPROCEDURE;
BEGIN
    ASSERT (SELECT NOT prosecdef AND prorettype = 'jsonb'::REGTYPE AND NOT proretset
            FROM pg_proc WHERE oid = importer);
    ASSERT has_function_privilege('authenticated', importer, 'EXECUTE');
    ASSERT NOT has_function_privilege('anon', importer, 'EXECUTE');
    ASSERT NOT has_function_privilege('service_role', importer, 'EXECUTE');
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
