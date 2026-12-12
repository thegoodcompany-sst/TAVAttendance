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

    PERFORM set_config('request.jwt.claim.sub', tutor::TEXT, TRUE);
    DELETE FROM student_results WHERE student_id = enrolled AND subject = 'Math';
    ASSERT FOUND, 'assigned tutor cannot remove a grade';
    INSERT INTO student_results (student_id, subject, grade, updated_by)
    VALUES (enrolled, 'Math', 'B4', tutor);
    INSERT INTO student_results (student_id, subject, grade, updated_by)
    VALUES (enrolled, 'Math', 'A2', tutor)
    ON CONFLICT (student_id, subject) DO UPDATE
        SET student_id = EXCLUDED.student_id, subject = EXCLUDED.subject,
            grade = EXCLUDED.grade, updated_by = EXCLUDED.updated_by;
    ASSERT EXISTS (SELECT FROM student_results WHERE student_id = enrolled AND grade = 'A2'
                   AND updated_by = tutor), 'assigned tutor could not save a correction';
    BEGIN
        UPDATE student_results SET updated_by = staff WHERE student_id = enrolled AND subject = 'Math';
        RAISE EXCEPTION 'tutor changed another editor attribution';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    DELETE FROM student_results WHERE student_id = unrelated OR subject = 'English';
    ASSERT NOT FOUND, 'tutor deleted a grade outside their class or subject';
    BEGIN
        INSERT INTO student_results (student_id, subject, grade, updated_by)
        VALUES (unrelated, 'English', 'A1', tutor);
        RAISE EXCEPTION 'tutor added an unrelated grade';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    PERFORM set_config('request.jwt.claim.sub', family::TEXT, TRUE);
    UPDATE student_results SET grade = 'A1', updated_by = family WHERE student_id = enrolled;
    ASSERT NOT FOUND, 'parent edited a grade';
    DELETE FROM student_results WHERE student_id = enrolled;
    ASSERT NOT FOUND, 'parent deleted a grade';
    BEGIN
        INSERT INTO student_results (student_id, subject, grade, updated_by)
        VALUES (unrelated, 'English', 'A1', family);
        RAISE EXCEPTION 'parent added a grade';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
END;
$$;

ROLLBACK;
\echo 'statement_role_checks_test: all assertions passed'
