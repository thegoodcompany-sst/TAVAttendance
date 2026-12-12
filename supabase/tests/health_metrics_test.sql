BEGIN;
SET LOCAL plpgsql.check_asserts = on;

DO $$
DECLARE
    staff UUID := gen_random_uuid();
    teacher UUID := gen_random_uuid();
    family UUID := gen_random_uuid();
    actor UUID;
    today CONSTANT DATE := '2099-10-26'; -- Monday in Singapore
    cutoff CONSTANT TIMESTAMPTZ := '2099-10-26 01:00:00+08';
    result JSONB;
BEGIN
    INSERT INTO auth.users(id, email, role, aud)
    SELECT id, id::TEXT || '@example.invalid', 'authenticated', 'authenticated'
    FROM unnest(ARRAY[staff, teacher, family]) AS u(id);
    UPDATE profiles SET role = 'admin' WHERE id = staff;
    UPDATE profiles SET role = 'tutor' WHERE id = teacher;
    UPDATE profiles SET role = 'parent' WHERE id = family;

    INSERT INTO app_events(occurred_at, platform, session_id, event_type, name, properties)
    VALUES
        ('2099-10-12 23:59:59+08', 'ios', 'fixture', 'error', 'outside', '{}'),
        ('2099-10-13 00:00:00+08', 'ios', 'fixture', 'ops', 'sync_result', '{"synced":20}'),
        ('2099-10-19 00:00:00+08', 'ios', 'fixture', 'ops', 'sync_failure', '{"pending_before":4}'),
        ('2099-10-25 15:59:59Z', 'ios', 'fixture', 'ops', 'sync_result', '{"synced":2}'),
        ('2099-10-25 16:00:00Z', 'ios', 'fixture', 'latency', 'load', '{"duration_ms":10}'),
        ('2099-10-25 16:00:01Z', 'ios', 'fixture', 'latency', 'load', '{"duration_ms":30}'),
        ('2099-10-25 16:00:02Z', 'web', 'fixture', 'latency', 'load', '{"duration_ms":27}'),
        ('2099-10-25 16:00:03Z', 'web', 'fixture', 'crash', 'load', '{}'),
        ('2099-10-25 16:00:04Z', 'web', 'fixture', 'ops', 'sync_result',
         '{"synced":"1; SELECT 1", "skipped":-1, "blocked_ended_session":true, "pending_before":"9999999999999999999"}'),
        (cutoff, 'android', 'fixture', 'ops', 'sync_failure', '{"pending_before":"7","extra":"private"}'),
        (cutoff + INTERVAL '1 second', 'ios', 'fixture', 'ops', 'sync_result', '{"synced":300}'),
        ('2099-10-27 00:00:00+08', 'ios', 'fixture', 'error', 'outside', '{}');

    -- Both sources exceed the default PostgREST page limit.
    INSERT INTO app_events(occurred_at, platform, session_id, event_type, name, properties)
    SELECT cutoff, 'android', 'fixture', 'error', 'synthetic_' || n, '{}'::JSONB
    FROM generate_series(1, 1001) AS n
    UNION ALL
    SELECT cutoff, 'android', 'fixture', 'ops', 'sync_result',
           '{"synced":"2","skipped":3,"blocked_ended_session":1}'::JSONB
    FROM generate_series(1, 1001);

    SET LOCAL ROLE anon;
    BEGIN
        PERFORM public.get_health_metrics(today, cutoff);
        RAISE EXCEPTION 'anonymous health read';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    SET LOCAL ROLE service_role;
    BEGIN
        PERFORM public.get_health_metrics(today, cutoff);
        RAISE EXCEPTION 'service role health read';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claim.role', 'authenticated', TRUE);
    PERFORM set_config('request.jwt.claims', '{}', TRUE);
    FOREACH actor IN ARRAY ARRAY[teacher, family, gen_random_uuid(), NULL] LOOP
        PERFORM set_config('request.jwt.claim.sub', COALESCE(actor::TEXT, ''), TRUE);
        BEGIN
            PERFORM public.get_health_metrics(today, cutoff);
            RAISE EXCEPTION 'non-admin health read';
        EXCEPTION WHEN insufficient_privilege THEN NULL;
        END;
    END LOOP;

    PERFORM set_config('request.jwt.claim.sub', staff::TEXT, TRUE);
    ASSERT public.get_health_metrics(today - 30, cutoff - INTERVAL '30 days') = '{"days":[]}'::JSONB;
    result := public.get_health_metrics(today, cutoff);
    ASSERT result = '{"days":[
        {"date":"2099-10-13","events":1,"errors":0,"crashes":0,"latencies":{},
         "attempts":0,"failures":0,"synced":0,"skipped":0,"blocked_ended_session":0,"pending_before":0},
        {"date":"2099-10-19","events":1,"errors":0,"crashes":0,"latencies":{},
         "attempts":1,"failures":1,"synced":0,"skipped":0,"blocked_ended_session":0,"pending_before":4},
        {"date":"2099-10-25","events":1,"errors":0,"crashes":0,"latencies":{},
         "attempts":1,"failures":0,"synced":2,"skipped":0,"blocked_ended_session":0,"pending_before":0},
        {"date":"2099-10-26","events":2009,"errors":1001,"crashes":1,"latencies":{"load":29},
         "attempts":1003,"failures":1,"synced":2002,"skipped":3003,"blocked_ended_session":1001,"pending_before":7}
    ]}'::JSONB, 'health aggregates, Singapore bounds or exposed fields changed';
END;
$$;

ROLLBACK;
\echo 'health_metrics_test: all assertions passed'
