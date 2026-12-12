import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createClient } from '@/lib/supabase/server'
import { getHealthMetrics } from './health'

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-25T17:00:00Z'))
})

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

const day = {
  date: '2026-10-26', events: 5, errors: 1, crashes: 1, latencies: { load: 60 },
  attempts: 2, failures: 1, synced: 2, skipped: 1, blocked_ended_session: 1, pending_before: 3,
}

function fixture(payload: unknown, status = 200) {
  const requests: unknown[] = []
  const client = createSupabaseClient('https://fixture.invalid', 'fixture', {
    accessToken: async () => 'fixture',
    global: {
      fetch: async (input, options) => {
        requests.push({
          path: new URL(String(input)).pathname, method: options?.method, body: JSON.parse(String(options?.body)),
        })
        return Response.json(payload, { status })
      },
    },
  })
  vi.mocked(createClient).mockResolvedValue(client)
  return requests
}

describe('health chart fetch window', () => {
  it('uses one Singapore window for both sources and separates daily and weekly error rates', async () => {
    const requests = fixture({ days: [
      { ...day, date: '2026-10-13', latencies: { load: 200 } },
      { ...day, date: '2026-10-19', latencies: { load: 100 }, attempts: 0, failures: 0 },
      { ...day, date: '2026-10-25', latencies: { load: 80 }, attempts: 1, failures: 0, synced: 20 },
      day,
    ] })
    const metrics = await getHealthMetrics()
    expect(requests).toEqual([{
      path: '/rest/v1/rpc/get_health_metrics', method: 'POST',
      body: { p_today: '2026-10-26', p_until: '2026-10-25T17:00:00.000Z' },
    }])
    expect(metrics.syncAttempts).toEqual({ current: 2, previous: 1, delta: 100 })
    expect(metrics.syncFailureRate).toEqual({ current: 50, previous: 0, delta: 100 })
    expect(metrics.syncTotals).toEqual({ synced: 2, skipped: 1, blockedEndedSession: 1, pendingBefore: 3 })
    expect(metrics.daily.at(-1)).toEqual({ date: '2026-10-26', events: 5, errors: 2 })
    expect(metrics.daily[1]).toEqual({ date: '2026-10-14', events: 0, errors: 0 })
    expect(metrics.errorRate.current).toBe(20)
    expect(metrics.crashes.current).toBe(1)
    expect(metrics.latencies).toEqual([{ name: 'load', current: 60, previous: 100, delta: -40 }])
  })

  it.each([
    // Sunday UTC is already Monday in Singapore.
    ['Monday', '2026-10-25T17:00:00Z', '2026-10-13', 1],
    ['Sunday', '2026-10-31T17:00:00Z', '2026-10-19', 7],
  ])('fetches all 14 days on %s while comparing calendar weeks', async (_day, now, start, currentDays) => {
    vi.setSystemTime(new Date(now))
    const days = Array.from({ length: 14 }, (_, index) => ({
      ...day, events: 2, errors: 2, crashes: 0,
      date: new Date(Date.parse(`${start}T00:00:00Z`) + index * 86_400_000).toISOString().slice(0, 10),
    }))
    fixture({ days })
    const metrics = await getHealthMetrics()
    expect(metrics.daily).toEqual(days.map(({ date }) => ({ date, events: 2, errors: 2 })))
    expect(metrics.eventCount.current).toBe(currentDays * 2)
    expect(metrics.eventCount.previous).toBe(14)
    expect(metrics.errorRate).toEqual({ current: 100, previous: 100, delta: 0 })
    expect(metrics.syncTotals.synced).toBe(currentDays * 2)
    expect(metrics.syncAttempts.previous).toBe(14)
  })

  it('preserves zero latencies and missing periods', async () => {
    fixture({ days: [
      { ...day, date: '2026-10-25', latencies: { previous: 120 } },
      { ...day, latencies: { zero: 0, current: 31.5 } },
    ] })
    const metrics = await getHealthMetrics()
    expect(metrics.latencies).toEqual([
      { name: 'current', current: 31.5, previous: 0, delta: 100 },
      { name: 'previous', current: 0, previous: 120, delta: -100 },
      { name: 'zero', current: 0, previous: 0, delta: 0 },
    ])
  })

  it('fills an empty window with zero days and zero rates', async () => {
    fixture({ days: [] })
    const metrics = await getHealthMetrics()
    expect(metrics.daily).toHaveLength(14)
    expect(metrics.daily.every(item => item.errors === 0 && item.events === 0)).toBe(true)
    expect(metrics.syncFailureRate).toEqual({ current: 0, previous: 0, delta: 0 })
    expect(metrics.errorRate).toEqual({ current: 0, previous: 0, delta: 0 })
    expect(metrics.latencies).toEqual([])
  })
})

describe('health aggregates', () => {
  it('reads totals above 1,000 and every latency in a single response', async () => {
    const latencies = Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`metric${i}`, i]))
    const requests = fixture({ days: [{
      ...day, events: 3002, errors: 2000, crashes: 0, latencies, attempts: 1001, synced: 2000, pending_before: 7,
    }] })
    const metrics = await getHealthMetrics()
    expect(requests).toHaveLength(1)
    expect(metrics.eventCount.current).toBe(3002)
    expect(metrics.daily.at(-1)).toMatchObject({ events: 3002, errors: 2000 })
    expect(metrics.latencies).toHaveLength(1001)
    expect(metrics.latencies[0]).toMatchObject({ name: 'metric1000', current: 1000 })
    expect(metrics.syncAttempts.current).toBe(1001)
    expect(metrics.syncFailureRate.current).toBe(0.1)
    expect(metrics.syncTotals).toMatchObject({ synced: 2000, pendingBefore: 7 })
  })

  it('propagates RPC errors', async () => {
    fixture({ message: 'Unavailable' }, 403)
    await expect(getHealthMetrics()).rejects.toThrow('getHealthMetrics: Unavailable')
  })

  it.each([
    null, {}, { days: null }, { days: [null] }, { days: [day, day] },
    { days: [{ ...day, date: '2026-10-12' }] },
    { days: [{ ...day, pending_before: undefined }] },
    { days: [{ ...day, attempts: '2' }] },
    { days: [{ ...day, failures: 3 }] },
    { days: [{ ...day, errors: 5 }] },
    { days: [{ ...day, latencies: [] }] },
    { days: [{ ...day, latencies: { load: -1 } }] },
  ])('rejects invalid response %# instead of showing partial totals', async payload => {
    fixture(payload)
    await expect(getHealthMetrics()).rejects.toThrow('getHealthMetrics: invalid')
  })
})
