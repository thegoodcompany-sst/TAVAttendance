BEGIN;
SET LOCAL plpgsql.check_asserts = on;
SET LOCAL plan_cache_mode = force_generic_plan;

DO $$
DECLARE
    staff CONSTANT UUID := '00000000-0000-0000-0000-000000000001';
    tutor CONSTANT UUID := '00000000-0000-0000-0000-000000000002';
    family CONSTANT UUID := '00000000-0000-0000-0000-000000000003';
    assigned UUID := gen_random_uuid();
    enrolled UUID := gen_random_uuid();
    unrelated UUID := gen_random_uuid();
    actor UUID;
    visible UUID[];
    grades TEXT[];
    plan JSON;
BEGIN
    INSERT INTO classes (id, name, subject) VALUES (assigned, 'Role fixture', 'Mathematics');
    INSERT INTO class_tutor_assignments (class_id, tutor_id) VALUES (assigned, tutor);
    INSERT INTO students (id, full_name) VALUES (enrolled, 'Enrolled'), (unrelated, 'Unrelated');
    INSERT INTO enrollments (class_id, student_id) VALUES (assigned, enrolled);
    INSERT INTO student_results (student_id, subject, grade) VALUES
        (enrolled, 'Math', 'A1'), (enrolled, 'English', 'B3'), (unrelated, 'Math', 'C5');

    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claim.role', 'authenticated', TRUE);
    PERFORM set_config('request.jwt.claims', '{}', TRUE);
    FOREACH actor IN ARRAY ARRAY[staff, tutor, family, NULL, tutor, staff] LOOP
        PERFORM set_config('request.jwt.claim.sub', coalesce(actor::TEXT, ''), TRUE);
        SELECT array_agg(id) INTO visible FROM students WHERE id IN (enrolled, unrelated);
        SELECT array_agg(grade ORDER BY grade) INTO grades FROM student_results
        WHERE student_id IN (enrolled, unrelated);

        IF actor = staff THEN
            ASSERT cardinality(visible) = 2 AND grades = ARRAY['A1','B3','C5'];
        ELSIF actor = tutor THEN
            ASSERT visible = ARRAY[enrolled] AND grades = ARRAY['A1'],
                'assignment and subject checks must be per row';
        ELSE
            ASSERT visible IS NULL AND grades IS NULL, 'previous actor leaked through the plan';
        END IF;
    END LOOP;

    EXECUTE 'EXPLAIN (FORMAT JSON, COSTS OFF) SELECT count(*) FROM public.students'
    INTO plan;
    ASSERT plan::TEXT LIKE '%InitPlan%' AND plan::TEXT NOT LIKE '%is_admin()%'
           AND plan::TEXT NOT LIKE '%is_tutor()%',
        'account roles must not be evaluated inside the student scan';
END;
$$;

ROLLBACK;
\echo 'statement_role_checks_test: all assertions passed'
