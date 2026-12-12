#!/usr/bin/env python3
"""Race sync and kiosk writes against direct edits in disposable local Supabase.

Run after `supabase db reset --local`:
    python3 supabase/tests/sync_attendance_concurrency_test.py
Uses Docker's psql, no host database driver or remote credentials. Only exact,
randomized test fixture IDs are removed. Requires the seeded local admin.
"""
import json
import subprocess
import time
import tomllib
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PROJECT = tomllib.loads((ROOT / 'supabase/config.toml').read_text())['project_id']
PSQL = ['docker', 'exec', '-i', f'supabase_db_{PROJECT}', 'psql', '-X', '-qAt',
        '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1']
ACTOR = '00000000-0000-0000-0000-000000000001'
AUTH = f"SET request.jwt.claim.sub = '{ACTOR}'; SET request.jwt.claim.role = 'authenticated'; SET ROLE authenticated;"


def query(sql):
    return subprocess.run(PSQL, input=sql, text=True, capture_output=True,
                          check=True, timeout=20).stdout.strip()


def literal(value):
    return "'" + str(value).replace("'", "''") + "'"


def race(kind, kiosk=False):
    student_id = str(uuid.uuid4())
    # Kiosk batches run in UUID order. Conflict on the last session to check
    # that the earlier class and its mutation receipt are rolled back too.
    sessions = sorted(str(uuid.uuid4()) for _ in range(2 if kiosk else 1))
    classes = [str(uuid.uuid4()) for _ in sessions]
    session_id = sessions[-1]
    session_list = ', '.join(map(literal, sessions))
    mutation = 'concurrency-' + str(uuid.uuid4())
    application = 'tava-cas-' + str(uuid.uuid4())
    where = f"session_id = '{session_id}' AND student_id = '{student_id}'"
    worker = None
    writer = None
    try:
        fixtures = ''.join(f"""
            INSERT INTO classes (id, name) VALUES ('{class_id}', 'CAS concurrency fixture');
            INSERT INTO sessions (id, class_id, session_date)
            VALUES ('{sid}', '{class_id}', (NOW() AT TIME ZONE 'Asia/Singapore')::DATE);
            INSERT INTO enrollments (student_id, class_id, enrolled_at)
            VALUES ('{student_id}', '{class_id}', NOW() - INTERVAL '1 day');
        """ for sid, class_id in zip(sessions, classes))
        query(f"INSERT INTO students (id, full_name) VALUES ('{student_id}', 'CAS concurrency fixture');" + fixtures)
        observed = {}
        if kind != 'insert':
            observed = json.loads(query(AUTH + f"""
                INSERT INTO attendance_records (session_id, student_id, status, client_mutation_id)
                SELECT id, '{student_id}', 'present', 'initial-' || id
                FROM sessions WHERE id IN ({session_list});
                SELECT jsonb_object_agg(session_id, marked_at) FROM attendance_records
                WHERE student_id = '{student_id}';
            """))
            assert set(observed) == set(sessions)

        writer = subprocess.Popen(PSQL, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, text=True, bufsize=1)
        writer.stdin.write("BEGIN; SET statement_timeout = '15s';\n" + AUTH +
                           f"SET application_name = '{application}-online';\n")
        if kind == 'insert':
            writer.stdin.write(f"INSERT INTO attendance_records (session_id, student_id, status, client_mutation_id) VALUES ('{session_id}', '{student_id}', 'late', '{mutation}-online');\n")
        elif kind == 'delete':
            writer.stdin.write(f"SELECT clear_attendance('{session_id}', '{student_id}', '{mutation}-online');\n")
        else:
            writer.stdin.write(f"UPDATE attendance_records SET status = 'late', client_mutation_id = '{mutation}-online' WHERE {where};\n")
        writer.stdin.write('\\echo READY\n')
        writer.stdin.flush()
        while True:
            line = writer.stdout.readline()
            if line.strip() == 'READY':
                break
            if not line:
                raise AssertionError('online writer failed: ' + writer.stderr.read())

        payload = [{
            'session_id': sid,
            'client_mutation_id': str(uuid.uuid4()),
            'observed_marked_at': observed.get(sid),
        } for sid in sessions]
        if kiosk:
            action = {'insert': 'sign_in', 'update': 'absent', 'clear': 'clear'}[kind]
            request = f"""DO $$ BEGIN
                PERFORM public.apply_kiosk_attendance(
                    '{student_id}', {literal(json.dumps(payload))}::jsonb, '{action}');
                RAISE EXCEPTION 'stale kiosk {action} succeeded';
            EXCEPTION WHEN SQLSTATE 'TA002' THEN NULL;
            END $$;"""
        else:
            payload[0].update(student_id=student_id, status=None if kind == 'clear' else 'absent')
            request = f"SELECT sync_attendance({literal(json.dumps(payload))}::jsonb);"
        worker = subprocess.Popen(PSQL, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, text=True)
        worker.stdin.write(AUTH + "SET statement_timeout = '15s';" +
                           f"SET application_name = '{application}'; {request}\n")
        worker.stdin.close()
        # Release the writer only once PostgreSQL confirms it blocks this request.
        deadline = time.monotonic() + 10
        while query(f"""SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity w JOIN pg_stat_activity blocker
            ON blocker.pid = ANY(pg_blocking_pids(w.pid))
            WHERE w.application_name = '{application}'
              AND blocker.application_name = '{application}-online'
        );""") != 't':
            if time.monotonic() > deadline or worker.poll() is not None:
                error = worker.stderr.read() if worker.poll() is not None else 'timeout'
                raise AssertionError(f'{kind}: request did not block on concurrent write: {error}')
        writer.stdin.write('COMMIT;\n\\q\n')
        writer.stdin.flush()
        writer.wait(timeout=10)
        assert writer.returncode == 0, writer.stderr.read()
        worker.wait(timeout=10)
        output = worker.stdout.read().strip()
        assert worker.returncode == 0, worker.stderr.read()
        if not kiosk:
            result = json.loads(output.splitlines()[-1])
            assert result['skipped_conflict'] == 1 and result['synced'] == 0, (kind, result)
        rows = query(f"""SELECT session_id, status, client_mutation_id FROM attendance_records
            WHERE student_id = '{student_id}' ORDER BY session_id;""").splitlines()
        expected = [] if kind == 'delete' else [f'{session_id}|late|{mutation}-online']
        if kiosk and kind != 'insert':
            expected.insert(0, f'{sessions[0]}|present|initial-{sessions[0]}')
        assert rows == expected, (kind, rows, expected)
        mutations = ', '.join(literal(item['client_mutation_id']) for item in payload)
        assert query(f"SELECT count(*) FROM attendance_mutation_receipts WHERE mutation_id IN ({mutations});") == '0'
        print(f'{"kiosk" if kiosk else "sync"} {kind}: concurrent correction preserved')
    finally:
        for process in (worker, writer):
            if process is not None and process.poll() is None:
                process.kill()
                process.wait(timeout=10)
        query(f"""
            BEGIN;
            SET LOCAL app.suppress_audit = 'on';
            SET LOCAL app.attendance_clear = 'on';
            DELETE FROM attendance_records WHERE student_id = '{student_id}' AND session_id IN ({session_list});
            DELETE FROM attendance_mutation_receipts WHERE student_id = '{student_id}';
            DELETE FROM enrollments WHERE student_id = '{student_id}';
            DELETE FROM students WHERE id = '{student_id}';
            DELETE FROM sessions WHERE id IN ({session_list});
            DELETE FROM classes WHERE id IN ({', '.join(map(literal, classes))});
            COMMIT;
        """)


if __name__ == '__main__':
    for scenario in ('update', 'clear', 'insert', 'delete'):
        race(scenario)
    for scenario in ('insert', 'update', 'clear'):
        race(scenario, kiosk=True)
    print('sync_attendance_concurrency_test: all assertions passed')
