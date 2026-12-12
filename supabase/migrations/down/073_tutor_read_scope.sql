BEGIN;

ALTER POLICY substitute_can_read_session ON public.sessions
USING (public.substitute_covers_session(id));

ALTER POLICY substitute_can_mark_attendance ON public.attendance_records
USING (
    EXISTS (
        SELECT 1 FROM public.sessions s
        WHERE s.id = attendance_records.session_id
          AND public.substitute_covers_session(s.id)
    )
    AND public.student_is_enrolled_for_session(session_id, student_id)
);

ALTER POLICY "classes: tutor reads assigned classes" ON public.classes
USING ((SELECT public.is_tutor()) AND public.tutor_owns_class(id));

ALTER POLICY "enrollments: tutor reads for their classes" ON public.enrollments
USING ((SELECT public.is_tutor()) AND public.tutor_owns_class(class_id));

ALTER POLICY "sessions: tutor reads/writes their class sessions" ON public.sessions
USING ((SELECT public.is_tutor()) AND public.tutor_owns_class(class_id));

ALTER POLICY "attendance_records: tutor reads/writes their sessions" ON public.attendance_records
USING (
    (SELECT public.is_tutor()) AND EXISTS (
        SELECT 1 FROM public.sessions s
        WHERE s.id = attendance_records.session_id
          AND public.tutor_owns_class(s.class_id)
    )
    AND public.student_is_enrolled_for_session(session_id, student_id)
);

COMMIT;
