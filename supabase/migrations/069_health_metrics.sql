BEGIN;

CREATE FUNCTION public.get_health_metrics(p_today DATE, p_until TIMESTAMPTZ)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF public.is_admin() IS NOT TRUE THEN
        RAISE EXCEPTION 'not authorized' USING ERRCODE = '42501';
    END IF;

    RETURN (
        -- Retain the peak of the existing per-platform, per-event-type p95s.
        WITH by_name AS (
            SELECT event_date, name, SUM(event_count) AS events,
                   SUM(event_count) FILTER (WHERE event_type = 'error') AS errors,
                   SUM(event_count) FILTER (WHERE event_type = 'crash') AS crashes,
                   MAX(duration_ms_p95) AS peak
            FROM public.app_events_daily
            WHERE event_date BETWEEN p_today - 13 AND p_today
            GROUP BY event_date, name
        ), daily AS (
            SELECT event_date, SUM(events) AS events,
                   COALESCE(SUM(errors), 0) AS errors,
                   COALESCE(SUM(crashes), 0) AS crashes,
                   COALESCE(jsonb_object_agg(name, peak) FILTER (WHERE peak IS NOT NULL), '{}') AS latencies
            FROM by_name
            GROUP BY event_date
        ), attempts AS (
            SELECT (occurred_at AT TIME ZONE 'Asia/Singapore')::DATE AS event_date, name,
                   properties->>'synced' AS synced,
                   properties->>'skipped' AS skipped,
                   properties->>'blocked_ended_session' AS blocked,
                   properties->>'pending_before' AS pending
            FROM public.app_events
            WHERE name IN ('sync_result', 'sync_failure')
              AND occurred_at >= (date_trunc('week', p_today::TIMESTAMP) - INTERVAL '7 days')
                                  AT TIME ZONE 'Asia/Singapore'
              AND occurred_at <= p_until
        ), sync AS (
            -- Clients send integers or decimal strings. Bound untrusted input before casting.
            SELECT event_date, COUNT(*) AS attempts,
                   COUNT(*) FILTER (WHERE name = 'sync_failure') AS failures,
                   SUM(CASE WHEN synced ~ '^[0-9]{1,9}$' THEN synced::INTEGER END) AS synced,
                   SUM(CASE WHEN skipped ~ '^[0-9]{1,9}$' THEN skipped::INTEGER END) AS skipped,
                   SUM(CASE WHEN blocked ~ '^[0-9]{1,9}$' THEN blocked::INTEGER END) AS blocked,
                   SUM(CASE WHEN pending ~ '^[0-9]{1,9}$' THEN pending::INTEGER END) AS pending
            FROM attempts
            GROUP BY event_date
        )
        SELECT jsonb_build_object('days', COALESCE(jsonb_agg(jsonb_build_object(
            'date', event_date,
            'events', daily.events,
            'errors', daily.errors,
            'crashes', daily.crashes,
            'latencies', daily.latencies,
            'attempts', COALESCE(sync.attempts, 0),
            'failures', COALESCE(sync.failures, 0),
            'synced', COALESCE(sync.synced, 0),
            'skipped', COALESCE(sync.skipped, 0),
            'blocked_ended_session', COALESCE(sync.blocked, 0),
            'pending_before', COALESCE(sync.pending, 0)
        ) ORDER BY event_date), '[]'))
        FROM daily LEFT JOIN sync USING (event_date)
    );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_health_metrics(DATE, TIMESTAMPTZ) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_health_metrics(DATE, TIMESTAMPTZ) TO authenticated;

DO $$
DECLARE
    health CONSTANT REGPROCEDURE := 'public.get_health_metrics(date,timestamptz)'::REGPROCEDURE;
BEGIN
    ASSERT (SELECT NOT prosecdef AND provolatile = 's' FROM pg_proc WHERE oid = health);
    ASSERT has_function_privilege('authenticated', health, 'EXECUTE');
    ASSERT NOT has_function_privilege('anon', health, 'EXECUTE');
    ASSERT NOT has_function_privilege('service_role', health, 'EXECUTE');
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
