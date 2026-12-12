BEGIN;

-- NULL substitutes would still invoke the date check under three-valued logic.
ALTER POLICY substitute_can_read_session ON public.sessions
USING (
    (SELECT public.is_tutor()) AND sub_tutor_id IS NOT NULL
    AND sub_tutor_id = (SELECT auth.uid()) AND public.substitute_covers_session(id)
);

ALTER POLICY substitute_can_mark_attendance ON public.attendance_records
USING (
    (SELECT public.is_tutor())
    AND EXISTS (
        SELECT 1 FROM public.sessions s
        WHERE s.id = attendance_records.session_id
          AND s.sub_tutor_id IS NOT NULL AND s.sub_tutor_id = (SELECT auth.uid())
          AND public.substitute_covers_session(s.id)
    )
    AND public.student_is_enrolled_for_session(session_id, student_id)
);

-- Compute the actor's current assignments once per statement. Keep the canonical
-- date and ownership predicate on each candidate assignment.
ALTER POLICY "classes: tutor reads assigned classes" ON public.classes
USING (
    (SELECT public.is_tutor()) AND id IN (
        SELECT a.class_id FROM public.class_tutor_assignments a
        WHERE a.tutor_id = (SELECT auth.uid()) AND public.tutor_owns_class(a.class_id)
    )
);

ALTER POLICY "enrollments: tutor reads for their classes" ON public.enrollments
USING (
    (SELECT public.is_tutor()) AND class_id IN (
        SELECT a.class_id FROM public.class_tutor_assignments a
        WHERE a.tutor_id = (SELECT auth.uid()) AND public.tutor_owns_class(a.class_id)
    )
);

ALTER POLICY "sessions: tutor reads/writes their class sessions" ON public.sessions
USING (
    (SELECT public.is_tutor()) AND class_id IN (
        SELECT a.class_id FROM public.class_tutor_assignments a
        WHERE a.tutor_id = (SELECT auth.uid()) AND public.tutor_owns_class(a.class_id)
    )
);

-- Check historical enrolment in the same query. A substitute has no ordinary
-- enrolment access and continues through student_is_enrolled_for_session above.
ALTER POLICY "attendance_records: tutor reads/writes their sessions" ON public.attendance_records
USING (
    (SELECT public.is_tutor()) AND EXISTS (
        SELECT 1 FROM public.sessions s JOIN public.enrollments e ON e.class_id = s.class_id
        WHERE s.id = attendance_records.session_id
          AND e.student_id = attendance_records.student_id
          AND s.class_id IN (
            SELECT a.class_id FROM public.class_tutor_assignments a
            WHERE a.tutor_id = (SELECT auth.uid()) AND public.tutor_owns_class(a.class_id)
          )
          AND (e.enrolled_at AT TIME ZONE 'Asia/Singapore')::DATE <= s.session_date
          AND (e.unenrolled_at IS NULL OR (e.unenrolled_at AT TIME ZONE 'Asia/Singapore')::DATE >= s.session_date)
    )
);

DO $$
BEGIN
    ASSERT (SELECT count(*) = 2 AND bool_and(qual LIKE '%substitute_covers_session%'
            AND qual LIKE '%is_tutor()%' AND qual LIKE '%sub_tutor_id%' AND qual LIKE '%auth.uid()%')
        FROM pg_policies WHERE schemaname = 'public'
          AND (tablename, policyname) IN (('sessions', 'substitute_can_read_session'),
                                        ('attendance_records', 'substitute_can_mark_attendance')));
    ASSERT (SELECT count(*) = 4 AND bool_and(qual LIKE '%class_tutor_assignments%tutor_owns_class%')
        FROM pg_policies WHERE schemaname = 'public' AND tablename IN
        ('classes', 'enrollments', 'sessions', 'attendance_records') AND policyname LIKE '%: tutor reads%');
END;
$$;

COMMIT;
