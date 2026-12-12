BEGIN;

DROP TRIGGER bind_dismissal_actor ON public.dismissals;
DROP FUNCTION public.bind_dismissal_actor();
DROP POLICY "student_results: record the editor" ON public.student_results;

-- For a clean replay. Restore the reviewed pre-072 ACLs on an existing installation.
REVOKE INSERT (session_id, student_id, dismissed_at),
       UPDATE (session_id, student_id, dismissed_at), DELETE
ON public.dismissals FROM authenticated;
REVOKE INSERT (student_id, subject, grade, updated_by),
       UPDATE (student_id, subject, grade, updated_by), DELETE
ON public.student_results FROM authenticated;
REVOKE SELECT ON public.profiles, public.student_results FROM authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
