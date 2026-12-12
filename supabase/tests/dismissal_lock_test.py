#!/usr/bin/env python3
"""Race admin dismissals against tutor attendance edits after a local Supabase reset."""
import itertools
import subprocess
import uuid

from attendance_session_lock_test import TUTOR, finish, ready, start, wait_for_lock
from sync_attendance_concurrency_test import ACTOR as ADMIN, query


def write(action, session, student, reject=False):
    where = f"session_id = '{session}' AND student_id = '{student}'"
    mutation = f'edit-{session}-{student}'
    actor = ADMIN if action in ('insert', 'activate') else TUTOR
    if action == 'insert':
        sql = f"""INSERT INTO dismissals (session_id, student_id, dismissed_at, dismissed_by)
                  VALUES ('{session}', '{student}', NOW(), auth.uid());"""
    elif action == 'activate':
        sql = f"""UPDATE dismissals SET dismissed_at = NOW(), dismissed_by = auth.uid()
                  WHERE {where} AND dismissed_at IS NULL;"""
    elif action == 'absent':
        sql = f"""UPDATE attendance_records SET status = 'absent',
                  client_mutation_id = '{mutation}' WHERE {where};"""
    else:
        sql = f"PERFORM clear_attendance('{session}', '{student}', '{mutation}');"
    if reject:
        sql += f"""
            RAISE EXCEPTION 'conflicting {action} succeeded';
            EXCEPTION WHEN SQLSTATE '23514' THEN NULL;"""
    else:
        sql += f" IF NOT FOUND THEN RAISE EXCEPTION '{action} affected no rows'; END IF;"
    return f"SET LOCAL request.jwt.claim.sub = '{actor}'; DO $$ BEGIN {sql} END $$;"


def race(dismissal, attendance, dismissal_first, rollback):
    cls, other_cls, session, other_session, student, other_student = (
        str(uuid.uuid4()) for _ in range(6))
    classes = f"'{cls}', '{other_cls}'"
    sessions = f"'{session}', '{other_session}'"
    students = f"'{student}', '{other_student}'"
    application = f'tava-dismissal-{session}'
    first, second = (dismissal, attendance) if dismissal_first else (attendance, dismissal)
    begin = 'BEGIN ISOLATION LEVEL READ COMMITTED; '
    holder = worker = None
    try:
        query(f"""
            BEGIN;
            INSERT INTO classes (id, name)
            VALUES ('{cls}', 'Dismissal fixture'), ('{other_cls}', 'Other class');
            INSERT INTO class_tutor_assignments (class_id, tutor_id, assigned_from)
            SELECT id, '{TUTOR}', CURRENT_DATE - 1 FROM classes WHERE id IN ({classes});
            INSERT INTO sessions (id, class_id, session_date, started_at)
            SELECT sid, cid, (NOW() AT TIME ZONE 'Asia/Singapore')::DATE, NOW()
            FROM (VALUES ('{session}'::uuid, '{cls}'::uuid),
                         ('{other_session}', '{other_cls}')) AS pairs(sid, cid);
            INSERT INTO students (id, full_name)
            VALUES ('{student}', 'Dismissal fixture'), ('{other_student}', 'Other student');
            INSERT INTO enrollments (student_id, class_id, enrolled_at) VALUES
                ('{student}', '{cls}', NOW() - INTERVAL '1 day'),
                ('{other_student}', '{cls}', NOW() - INTERVAL '1 day'),
                ('{student}', '{other_cls}', NOW() - INTERVAL '1 day');
            SET LOCAL request.jwt.claim.sub = '{TUTOR}';
            INSERT INTO attendance_records (session_id, student_id, status, client_mutation_id)
            SELECT s.id, e.student_id, 'present', 'initial-' || s.id || '-' || e.student_id
            FROM sessions s JOIN enrollments e USING (class_id) WHERE s.id IN ({sessions});
            COMMIT;
        """)
        if dismissal == 'activate':
            query(f"""INSERT INTO dismissals (session_id, student_id)
                      SELECT session_id, student_id FROM attendance_records
                      WHERE session_id IN ({sessions});""")

        holder = start(begin + write(first, session, student), application + '-holder', True)
        ready(holder)
        worker = start(begin + write(second, session, student, reject=not rollback)
                       + ' COMMIT;', application)
        wait_for_lock(worker, application)
        assert query(f"""SELECT EXISTS (
            SELECT FROM pg_stat_activity w JOIN pg_stat_activity h
              ON h.pid = ANY(pg_blocking_pids(w.pid))
            WHERE w.application_name = '{application}'
              AND h.application_name = '{application}-holder'
        );""") == 't', 'worker was not blocked by the first write'
        # Both independent writes must complete before releasing the conflicting pair.
        query(begin + "SET LOCAL request.jwt.claim.role = 'authenticated'; "
              + "SET LOCAL ROLE authenticated; SET LOCAL lock_timeout = '2s'; "
              + write(second, session, other_student)
              + write(second, other_session, student) + ' COMMIT;')
        holder.stdin.write(('ROLLBACK' if rollback else 'COMMIT') + ';\n\\q\n')
        holder.stdin.flush()
        finish(holder)
        finish(worker)

        where = f"session_id = '{session}' AND student_id = '{student}'"
        result = query(f"""
            SELECT (SELECT status FROM attendance_records WHERE {where}),
                   (SELECT CASE WHEN dismissed_at IS NULL THEN 'inactive'
                                WHEN dismissed_by = '{ADMIN}' THEN 'active'
                                ELSE 'wrong actor' END FROM dismissals WHERE {where}),
                   (SELECT count(*) FROM attendance_mutation_receipts WHERE {where});
        """)
        winner = second if rollback else first
        if winner == dismissal:
            expected = 'present|active|0'
        else:
            status = 'absent' if attendance == 'absent' else ''
            placeholder = 'inactive' if dismissal == 'activate' else ''
            # Both archive the previous mark. Clear also records its own mutation.
            receipts = 2 if attendance == 'clear' else 1
            expected = f'{status}|{placeholder}|{receipts}'
        assert result == expected, (first, second, rollback, result, expected)
        print(f'{first} then {second}, rollback={rollback} passed')
    finally:
        for process in (holder, worker):
            if process is not None:
                if not process.stdin.closed:
                    process.stdin.close()
                try:
                    process.wait(timeout=20)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)
        query(f"""
            BEGIN;
            SET LOCAL app.suppress_audit = 'on';
            SET LOCAL app.attendance_clear = 'on';
            DELETE FROM dismissals WHERE session_id IN ({sessions});
            DELETE FROM attendance_records WHERE session_id IN ({sessions});
            DELETE FROM attendance_mutation_receipts WHERE session_id IN ({sessions});
            DELETE FROM enrollments WHERE class_id IN ({classes});
            DELETE FROM students WHERE id IN ({students});
            DELETE FROM sessions WHERE id IN ({sessions});
            DELETE FROM class_tutor_assignments WHERE class_id IN ({classes});
            DELETE FROM classes WHERE id IN ({classes});
            DELETE FROM audit_log WHERE record_id IN ({students}, {classes}, {sessions})
               OR new_data->>'student_id' IN ({students}) OR old_data->>'student_id' IN ({students});
            COMMIT;
        """)


if __name__ == '__main__':
    for case in itertools.product(('insert', 'activate'), ('absent', 'clear'),
                                  (True, False), (False, True)):
        race(*case)
    print('dismissal_lock_test: all assertions passed')
