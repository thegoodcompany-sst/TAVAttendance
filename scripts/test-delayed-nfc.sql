-- Disposable CI database only. The migrations commit independently.
-- Run with psql -X -v ci=true -f scripts/test-delayed-nfc.sql after the SQL suite.
\set ON_ERROR_STOP on
\if :{?ci}
\else
    \set ci false
\endif
\if :{?local_port}
\else
    \set local_port 54322
\endif
SELECT :'ci' = 'true' AND :'HOST' = '127.0.0.1' AND :'PORT' = :'local_port'
   AND current_database() = 'postgres' AND current_user = 'postgres'
   AND (inet_server_addr() <<= '127.0.0.0/8' OR inet_server_addr() <<= '172.16.0.0/12')
   AS local_ci \gset
\if :local_ci
\else
    DO $$ BEGIN RAISE EXCEPTION 'Requires explicit CI mode and local Supabase'; END $$;
\endif

SET plpgsql.check_asserts = on;
DO $$
BEGIN
    IF (SELECT count(*) FROM auth.users) <> 4
       OR (SELECT count(*) FROM public.profiles) <> 4
       OR (SELECT count(*) FROM public.students) <> 5
       OR (SELECT count(*) FROM auth.users u JOIN public.profiles p ON p.id = u.id
           JOIN (VALUES (1,'admin','admin'), (2,'tutor','tutor'), (3,'parent','parent'),
                        (4,'station','arrival_station')) AS seed(n, account, role)
             ON u.id = ('00000000-0000-0000-0000-00000000000' || seed.n)::uuid
            AND u.email = seed.account || '@local.tava.invalid' AND p.role = seed.role) <> 4
       OR EXISTS (SELECT FROM public.nfc_tag_bindings)
       OR NOT EXISTS (SELECT FROM public.feature_flags WHERE key = 'nfc_sign_in' AND enabled IS FALSE)
    THEN
        RAISE EXCEPTION 'Refusing delayed NFC rehearsal outside a fresh seed fixture';
    END IF;
END $$;

-- Check both 062 definitions here. The concurrency tests exercise actual waits.
CREATE FUNCTION pg_temp.check_session_locks(expected boolean) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
    ASSERT (SELECT prosecdef = expected AND (prosrc ILIKE '%FOR SHARE%') = expected
            FROM pg_proc WHERE oid = 'public.check_session_not_ended()'::regprocedure),
        'unexpected session trigger lock or security mode';
    ASSERT (SELECT (prosrc ILIKE '%FOR SHARE%') = expected FROM pg_proc
            WHERE oid = 'public.apply_attendance_clear(uuid,uuid,text,boolean,timestamptz)'::regprocedure),
        'unexpected clear helper lock';
END $$;

CREATE TEMP VIEW rehearsal_functions AS
SELECT p.oid::regprocedure::text AS signature, pg_get_functiondef(p.oid) AS definition,
       p.proowner, p.proacl
FROM pg_proc p
WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f'
  AND p.proname IN (
      'is_admin', 'is_parent', 'is_tutor', 'is_arrival_station',
      'check_session_not_ended', 'apply_attendance_clear',
      'get_parent_dismissals', 'mark_safely_home', 'notify_parent_on_dismissal',
      'export_student_personal_data', 'get_kiosk_roster', 'apply_kiosk_attendance',
      'prepare_kiosk_classes', 'prepare_kiosk_roster', 'get_web_viewer',
      'import_students_with_consent', 'check_dismissal_attendance', 'check_attendance_dismissal',
      'get_health_metrics', 'get_attendance_trends', 'get_staff_dashboard', 'bind_dismissal_actor',
      'update_retrospective_session', 'get_roster_for_date'
  );
CREATE TEMP TABLE before_rehearsal AS TABLE rehearsal_functions;
CREATE TEMP VIEW rehearsal_policies AS
SELECT * FROM pg_policies WHERE schemaname = 'public';
CREATE TEMP TABLE before_policies AS TABLE rehearsal_policies;
CREATE TEMP VIEW rehearsal_grants AS
SELECT table_name, column_name, privilege_type, is_grantable
FROM information_schema.column_privileges
WHERE table_schema = 'public' AND table_name IN ('profiles', 'student_results', 'dismissals')
  AND grantee = 'authenticated';
CREATE TEMP TABLE before_grants AS TABLE rehearsal_grants;

\ir ../supabase/migrations/down/076_function_privileges.sql
\ir ../supabase/migrations/down/075_preserve_session_notes.sql
\ir ../supabase/migrations/down/074_staff_dashboard.sql
\ir ../supabase/migrations/down/073_tutor_read_scope.sql
\ir ../supabase/migrations/down/072_client_table_access.sql
\ir ../supabase/migrations/down/071_attendance_trends.sql
\ir ../supabase/migrations/down/070_statement_role_checks.sql
\ir ../supabase/migrations/down/069_health_metrics.sql
\ir ../supabase/migrations/down/068_dismissal_attendance.sql
\ir ../supabase/migrations/down/067_import_students.sql
\ir ../supabase/migrations/down/066_web_viewer.sql
\ir ../supabase/migrations/down/065_prepare_kiosk_roster.sql
\ir ../supabase/migrations/down/064_kiosk_attendance.sql
\ir ../supabase/migrations/down/063_family_tuition_scope.sql
BEGIN;
\ir ../supabase/migrations/down/062_attendance_session_lock.sql
\ir ../supabase/migrations/down/059_nfc_arrival_station.sql
SELECT pg_temp.check_session_locks(false);
COMMIT;

\if :{?test_controls}
    \if :test_controls
        \! python3 supabase/tests/attendance_session_lock_test.py --pre-062-control
        \if :SHELL_ERROR
            DO $$ BEGIN RAISE EXCEPTION 'pre-062 control failed'; END $$;
        \endif
    \endif
\endif

\echo Testing 061 through 076 with 059 held
\ir ../supabase/migrations/061_fail_closed_role_checks.sql
\ir ../supabase/migrations/062_attendance_session_lock.sql
\ir ../supabase/migrations/063_family_tuition_scope.sql
\ir ../supabase/migrations/064_kiosk_attendance.sql
\ir ../supabase/migrations/065_prepare_kiosk_roster.sql
\ir ../supabase/migrations/066_web_viewer.sql
\ir ../supabase/migrations/067_import_students.sql
\ir ../supabase/migrations/068_dismissal_attendance.sql
\ir ../supabase/migrations/069_health_metrics.sql
\ir ../supabase/migrations/070_statement_role_checks.sql
\ir ../supabase/migrations/071_attendance_trends.sql
\ir ../supabase/migrations/072_client_table_access.sql
\ir ../supabase/migrations/073_tutor_read_scope.sql
\ir ../supabase/migrations/074_staff_dashboard.sql
\ir ../supabase/migrations/075_preserve_session_notes.sql
\ir ../supabase/migrations/076_function_privileges.sql
SELECT pg_temp.check_session_locks(true);
DO $$
BEGIN
    ASSERT to_regclass('public.nfc_tag_bindings') IS NULL;
    ASSERT to_regprocedure('public.is_arrival_station()') IS NULL;
    ASSERT NOT EXISTS (SELECT FROM public.feature_flags WHERE key = 'nfc_sign_in');
    ASSERT is_admin() IS FALSE AND is_tutor() IS FALSE AND is_parent() IS FALSE;
END $$;
\ir ../supabase/tests/study_space_exclusion_contract_test.sql
\ir ../supabase/tests/kiosk_attendance_test.sql
\ir ../supabase/tests/native_kiosk_test.sql
\ir ../supabase/tests/dismissal_integrity_test.sql
\ir ../supabase/tests/health_metrics_test.sql
\ir ../supabase/tests/statement_role_checks_test.sql
\ir ../supabase/tests/tutor_read_scope_test.sql
\ir ../supabase/tests/staff_dashboard_test.sql
\ir ../supabase/tests/retrospective_sessions_test.sql
\ir ../supabase/tests/attendance_trends_test.sql
\ir ../supabase/tests/web_viewer_test.sql
\ir ../supabase/tests/import_students_test.sql
\ir ../supabase/tests/function_privilege_sweep_test.sql

\echo Testing delayed 059 followed by 061 and 063
BEGIN;
\ir ../supabase/migrations/059_nfc_arrival_station.sql
COMMIT;
\ir ../supabase/migrations/061_fail_closed_role_checks.sql
\ir ../supabase/migrations/063_family_tuition_scope.sql
DO $$
BEGIN
    ASSERT (SELECT enabled IS FALSE FROM public.feature_flags WHERE key = 'nfc_sign_in');
    UPDATE public.profiles SET role = 'arrival_station'
    WHERE id = '00000000-0000-0000-0000-000000000004' AND role = 'parent';
    ASSERT FOUND, 'expected 059 rollback to demote the seed station';
    ASSERT NOT EXISTS (
        (TABLE rehearsal_functions EXCEPT TABLE before_rehearsal)
        UNION ALL
        (TABLE before_rehearsal EXCEPT TABLE rehearsal_functions)
    ), 'function definition, owner or grants changed after rollback and replay';
    ASSERT NOT EXISTS (
        (TABLE rehearsal_policies EXCEPT TABLE before_policies)
        UNION ALL
        (TABLE before_policies EXCEPT TABLE rehearsal_policies)
    ), 'row access changed after rollback and replay';
    ASSERT NOT EXISTS (
        (TABLE rehearsal_grants EXCEPT TABLE before_grants)
        UNION ALL
        (TABLE before_grants EXCEPT TABLE rehearsal_grants)
    ), 'client table grants changed after rollback and replay';
END $$;
\ir ../supabase/tests/fail_closed_role_checks_test.sql
\ir ../supabase/tests/study_space_exclusion_contract_test.sql
\ir ../supabase/tests/nfc_arrival_station_test.sql
