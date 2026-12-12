BEGIN;
SET LOCAL search_path = public, pg_temp;
SET LOCAL quote_all_identifiers = off;

CREATE TEMP TABLE previous_visibility ON COMMIT DROP AS
SELECT tablename, policyname, qual, with_check
FROM pg_catalog.pg_policies WHERE schemaname = 'public';

ALTER POLICY "students: admin full access" ON public.students
USING (public.is_admin());
ALTER POLICY "student_results: admin full access" ON public.student_results
USING (public.is_admin());
ALTER POLICY "enrollments: admin full access" ON public.enrollments
USING (public.is_admin());
ALTER POLICY "class_tutor_assignments: admin full access" ON public.class_tutor_assignments
USING (public.is_admin());
ALTER POLICY "classes: admin full access" ON public.classes
USING (public.is_admin());
ALTER POLICY "sessions: admin full access" ON public.sessions
USING (public.is_admin());
ALTER POLICY "attendance_records: admin full access" ON public.attendance_records
USING (public.is_admin());
ALTER POLICY "parent_student_links: admin full access" ON public.parent_student_links
USING (public.is_admin());
ALTER POLICY "app_events: admin read" ON public.app_events
USING (public.is_admin());
ALTER POLICY "consent_records: admin read" ON public.consent_records
USING (public.is_admin());
ALTER POLICY "data_disclosures: admin read" ON public.data_disclosures
USING (public.is_admin());
ALTER POLICY "dismissals: admin only" ON public.dismissals
USING (public.is_admin());
ALTER POLICY "messages: admin only" ON public.messages
USING (public.is_admin());
ALTER POLICY "result_slips: admin only" ON public.result_slips
USING (public.is_admin());
ALTER POLICY "profiles: read own or admin" ON public.profiles
USING (id = auth.uid() OR public.is_admin());
ALTER POLICY "class_tutor_assignments: tutor reads own" ON public.class_tutor_assignments
USING (public.is_tutor() AND tutor_id = auth.uid());
ALTER POLICY "classes: tutor reads assigned classes" ON public.classes
USING (public.is_tutor() AND public.tutor_owns_class(id));
ALTER POLICY "enrollments: tutor reads for their classes" ON public.enrollments
USING (public.is_tutor() AND public.tutor_owns_class(class_id));
ALTER POLICY "sessions: tutor reads/writes their class sessions" ON public.sessions
USING (public.is_tutor() AND public.tutor_owns_class(class_id));
ALTER POLICY "students: tutor can read enrolled students" ON public.students
USING (
    public.is_tutor() AND EXISTS (
        SELECT 1
        FROM public.enrollments e
        JOIN public.class_tutor_assignments cta ON cta.class_id = e.class_id
        WHERE e.student_id = students.id
          AND e.is_active = TRUE
          AND cta.tutor_id = auth.uid()
          AND cta.assigned_from <= (NOW() AT TIME ZONE 'Asia/Singapore')::DATE
          AND (
                cta.assigned_until IS NULL
                OR cta.assigned_until >= (NOW() AT TIME ZONE 'Asia/Singapore')::DATE
              )
    )
);

ALTER POLICY "student_results: tutor manages enrolled students" ON public.student_results
USING (
    public.is_tutor() AND EXISTS (
        SELECT 1
        FROM public.enrollments e
        JOIN public.classes c ON c.id = e.class_id
        JOIN public.class_tutor_assignments cta ON cta.class_id = e.class_id
        WHERE e.student_id = student_results.student_id
          AND e.is_active = TRUE
          AND c.is_active = TRUE
          AND cta.tutor_id = auth.uid()
          AND cta.assigned_from <= (NOW() AT TIME ZONE 'Asia/Singapore')::DATE
          AND (
                cta.assigned_until IS NULL
                OR cta.assigned_until >= (NOW() AT TIME ZONE 'Asia/Singapore')::DATE
              )
          AND (
                (student_results.subject = 'Math'
                 AND LOWER(BTRIM(c.subject)) LIKE 'math%')
                OR (student_results.subject = 'English'
                    AND LOWER(BTRIM(c.subject)) LIKE 'eng%')
              )
    )
);

ALTER POLICY "attendance_records: tutor reads/writes their sessions" ON public.attendance_records
USING (
    public.is_tutor() AND EXISTS (
        SELECT 1 FROM public.sessions s
        WHERE s.id = attendance_records.session_id
          AND public.tutor_owns_class(s.class_id)
    )
    AND public.student_is_enrolled_for_session(
        attendance_records.session_id,
        attendance_records.student_id
    )
);

DO $$
DECLARE
    changed INTEGER;
    equivalent BOOLEAN;
BEGIN
    SELECT COUNT(*), BOOL_AND(
        REPLACE(REPLACE(REPLACE(prior.qual,
            '( SELECT is_admin() AS is_admin)', 'is_admin()'),
            '( SELECT is_tutor() AS is_tutor)', 'is_tutor()'),
            '( SELECT auth.uid() AS uid)', 'auth.uid()') IS NOT DISTINCT FROM p.qual
        AND p.with_check IS NOT DISTINCT FROM prior.with_check
    ) INTO changed, equivalent
    FROM pg_catalog.pg_policies p
    JOIN pg_temp.previous_visibility prior USING (tablename, policyname)
    WHERE p.schemaname = 'public'
      AND (p.qual IS DISTINCT FROM prior.qual OR p.with_check IS DISTINCT FROM prior.with_check);
    IF changed <> 22 OR equivalent IS NOT TRUE THEN
        RAISE EXCEPTION 'Role lookup changed the scope of a visibility policy or found unexpected policies';
    END IF;
END;
$$;

COMMIT;
