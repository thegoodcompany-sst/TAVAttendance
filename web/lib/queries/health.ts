import { createClient } from '@/lib/supabase/server'
import { weekStartOf } from '@/lib/date'
import { attendanceDate } from './attendance'
import { calendarWindow } from './analytics-helpers'

type HealthMetric = {
  current: number
  previous: number
  delta: number
}

export type HealthMetrics = {
  eventCount: HealthMetric
  errorRate: HealthMetric
  crashes: HealthMetric
  syncAttempts: HealthMetric
  syncFailureRate: HealthMetric
  latencies: Array<{ name: string } & HealthMetric>
  syncTotals: { synced: number; skipped: number; blockedEndedSession: number; pendingBefore: number }
  daily: Array<{ date: string; events: number; errors: number }>
}

function percentDelta(current: number, previous: number): number {
  if (previous === 0) return current === 0 ? 0 : 100
  return Math.round(((current - previous) * 1000) / previous) / 10
}

const counters = [
  'events', 'errors', 'crashes', 'attempts', 'failures', 'synced', 'skipped', 'blocked_ended_session', 'pending_before',
] as const

type HealthDay = Record<typeof counters[number], number> & {
  date: string
  latencies: Record<string, number>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isHealthDay(day: unknown): day is HealthDay {
  if (!isRecord(day) || typeof day.date !== 'string' || !isRecord(day.latencies)) return false
  return counters.every(key => {
    const count = day[key]
    return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0
  }) && Object.values(day.latencies).every(ms => typeof ms === 'number' && Number.isFinite(ms) && ms >= 0)
}

export async function getHealthMetrics(): Promise<HealthMetrics> {
  const today = attendanceDate()
  const until = new Date().toISOString()
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('get_health_metrics', {
    p_today: today, p_until: until,
  })
  if (error !== null) throw new Error(`getHealthMetrics: ${error?.message ?? 'invalid response'}`)
  if (!Array.isArray(data?.days)) throw new Error('getHealthMetrics: invalid response')

  const currentStart = weekStartOf(today)
  const dates = calendarWindow(today, 14)
  const previousStart = weekStartOf(dates[6]) // Seven days before the last chart date.
  const week = () => ({ events: 0, errors: 0, crashes: 0, attempts: 0, failures: 0 })
  const current = week()
  const previous = week()
  const syncTotals = { synced: 0, skipped: 0, blockedEndedSession: 0, pendingBefore: 0 }
  const daily = new Map(dates.map(date => [date, { date, events: 0, errors: 0 }]))
  const latency = new Map<string, { current: number; previous: number }>()

  let lastDate = ''
  for (const row of data.days) {
    if (!isHealthDay(row) || row.date <= lastDate || !daily.has(row.date)
      || row.errors + row.crashes > row.events || row.failures > row.attempts || row.attempts > row.events) {
      throw new Error('getHealthMetrics: invalid day')
    }
    lastDate = row.date
    daily.set(row.date, { date: row.date, events: row.events, errors: row.errors + row.crashes })
    // The rolling chart can include days before the previous calendar week.
    const period = row.date >= currentStart ? 'current' : row.date >= previousStart ? 'previous' : null
    for (const [name, ms] of Object.entries(row.latencies)) {
      const peak = latency.get(name) ?? { current: 0, previous: 0 }
      if (period) peak[period] = Math.max(peak[period], ms)
      latency.set(name, peak)
    }
    if (!period) continue
    const target = period === 'current' ? current : previous
    target.events += row.events
    target.errors += row.errors
    target.crashes += row.crashes
    target.attempts += row.attempts
    target.failures += row.failures
    if (period === 'current') {
      syncTotals.synced += row.synced
      syncTotals.skipped += row.skipped
      syncTotals.blockedEndedSession += row.blocked_ended_session
      syncTotals.pendingBefore += row.pending_before
    }
  }

  const metric = (current: number, previous: number): HealthMetric => ({
    current, previous, delta: percentDelta(current, previous),
  })
  const rate = (count: number, total: number) => total > 0 ? Math.round((count * 1000) / total) / 10 : 0
  return {
    eventCount: metric(current.events, previous.events),
    errorRate: metric(rate(current.errors, current.events), rate(previous.errors, previous.events)),
    crashes: metric(current.crashes, previous.crashes),
    syncAttempts: metric(current.attempts, previous.attempts),
    syncFailureRate: metric(rate(current.failures, current.attempts), rate(previous.failures, previous.attempts)),
    latencies: [...latency].map(([name, peak]) => ({ name, ...metric(peak.current, peak.previous) }))
      .sort((a, b) => b.current - a.current),
    syncTotals,
    daily: [...daily.values()],
  }
}
