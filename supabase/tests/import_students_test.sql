BEGIN;
SET LOCAL plpgsql.check_asserts = on;

-- Fail after the student insert to exercise rollback of just that row.
CREATE FUNCTION pg_temp.reject_test_consent() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT FROM public.students WHERE id = NEW.student_id AND full_name = 'Fail consent') THEN
        RAISE check_violation USING MESSAGE = 'Private fixture detail';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER reject_test_consent BEFORE INSERT ON public.consent_records
    FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_test_consent();

DO $$
DECLARE
    staff UUID := gen_random_uuid();
    teacher UUID := gen_random_uuid();
    family UUID := gen_random_uuid();
    actor UUID;
    batch JSONB;
    result JSONB;
    first_id UUID;
    last_id UUID;
    initial_students BIGINT := (SELECT count(*) FROM public.students);
    initial_consents BIGINT := (SELECT count(*) FROM public.consent_records);
BEGIN
    INSERT INTO auth.users(id, email, role, aud)
    SELECT id, id::TEXT || '@example.invalid', 'authenticated', 'authenticated'
    FROM unnest(ARRAY[staff, teacher, family]) AS u(id);
    UPDATE public.profiles SET role = 'admin' WHERE id = staff;
    UPDATE public.profiles SET role = 'tutor' WHERE id = teacher;
    UPDATE public.profiles SET role = 'parent' WHERE id = family;

    SET LOCAL ROLE anon;
    BEGIN
        PERFORM public.import_students_with_consent('[{"full_name":"Anonymous"}]');
        ASSERT FALSE, 'anonymous import succeeded';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claim.role', 'authenticated', TRUE);
    PERFORM set_config('request.jwt.claims', '{}', TRUE);
    FOREACH actor IN ARRAY ARRAY[teacher, family, gen_random_uuid(), NULL] LOOP
        PERFORM set_config('request.jwt.claim.sub', coalesce(actor::TEXT, ''), TRUE);
        BEGIN
            PERFORM public.import_students_with_consent('[{"full_name":"Unauthorized"}]');
            ASSERT FALSE, 'non-admin import succeeded';
        EXCEPTION WHEN insufficient_privilege THEN NULL;
        END;
    END LOOP;
    PERFORM set_config('request.jwt.claim.sub', staff::TEXT, TRUE);

    SELECT jsonb_agg(jsonb_build_object('full_name', 'Fixture ' || i))
    INTO batch FROM generate_series(1, 101) AS n(i);
    FOREACH result IN ARRAY ARRAY[NULL, 'null'::JSONB, '{}', '[]', batch] LOOP
        BEGIN
            PERFORM public.import_students_with_consent(result);
            ASSERT FALSE, 'invalid batch accepted';
        EXCEPTION WHEN invalid_parameter_value THEN NULL;
        END;
    END LOOP;

    result := public.import_students_with_consent('[
        {"full_name":" First ", "date_of_birth":"2016-02-29", "school":" School ",
         "year_of_study":" P4 ", "notes":" Example "},
        null, 1, [], {}, {"full_name":"   "}, {"full_name":false},
        {"full_name":"Wrong type", "school":{}},
        {"full_name":"Spoof", "granted_by":"other", "source_note":"other"},
        {"full_name":"Impossible", "date_of_birth":"2015-02-29"},
        {"full_name":"Ambiguous", "date_of_birth":"01/02/2015"},
        {"full_name":"Future", "date_of_birth":"9999-01-01"},
        {"full_name":"Notes", "notes":"S0000000X"},
        {"full_name":"Fail consent"},
        {"full_name":"Last", "date_of_birth":null, "school":"", "year_of_study":null}
    ]');
    first_id := (result->0->>'id')::UUID;
    last_id := (result->(-1)->>'id')::UUID;
    ASSERT first_id <> last_id;
    ASSERT (result->0) - 'id' = '{"full_name":"First","date_of_birth":"2016-02-29",
        "school":"School","year_of_study":"P4","notes":"Example"}'::JSONB;
    ASSERT (result->(-1)) - 'id' = '{"full_name":"Last","date_of_birth":null,
        "school":null,"year_of_study":null,"notes":null}'::JSONB;
    ASSERT result - 0 - (-1) = '[
        {"error":"invalid_input"}, {"error":"invalid_input"}, {"error":"invalid_input"},
        {"error":"invalid_input"}, {"error":"invalid_input"}, {"error":"invalid_input"},
        {"error":"invalid_input"}, {"error":"invalid_input"},
        {"error":"invalid_date"}, {"error":"invalid_date"}, {"error":"invalid_date"},
        {"error":"rejected"}, {"error":"rejected"}
    ]'::JSONB, 'expected one safe error in input order for each invalid row';
    RESET ROLE;
    ASSERT (SELECT count(*) FROM public.students) = initial_students + 2;
    ASSERT (SELECT count(*) FROM public.consent_records) = initial_consents + 2;
    ASSERT (
        SELECT count(DISTINCT student_id) = 2 FROM public.consent_records
        WHERE student_id IN (first_id, last_id) AND granted_by = staff
          AND consent_type = 'data_collection' AND status = 'granted'
          AND method = 'admin_attestation' AND source_note = 'bulk_import'
          AND notice_version = (SELECT version FROM public.policy_documents
                                WHERE doc_type = 'data_protection_notice' AND is_current)
    );

    SET LOCAL ROLE authenticated;
    result := public.import_students_with_consent(batch - 100);
    ASSERT (SELECT count(DISTINCT value->>'id') FROM jsonb_array_elements(result)) = 100;
    RESET ROLE;

    UPDATE public.policy_documents SET is_current = FALSE
    WHERE doc_type = 'data_protection_notice' AND is_current;
    SET LOCAL ROLE authenticated;
    BEGIN
        PERFORM public.import_students_with_consent('[{"full_name":"Missing notice"}]');
        ASSERT FALSE, 'missing notice did not abort the batch';
    EXCEPTION WHEN raise_exception THEN
        ASSERT SQLERRM = 'no current data protection notice is published';
    END;
    RESET ROLE;
END;
$$;

ROLLBACK;
\echo 'import_students_test: all assertions passed'
