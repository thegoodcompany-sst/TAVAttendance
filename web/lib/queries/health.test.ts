import { afterEach, describe, expect, it, vi } from 'vitest'
import { createClient } from '@/lib/supabase/server'
import { getHealthMetrics } from './health'

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

type DailyRow = {
  event_date: string
  event_type: string
  name: string
  event_count: number
  duration_ms_p95: number | null
}

type SyncRow = {
  id: string
  occurred_at: string
  name: string
  properties: Record<string, number>
}

type Order = [column: string, options?: { ascending?: boolean }]
type FakeResponse = { data: unknown[] | null; error: { message: string } | null }

/** The chain methods these two reads use, with a hard row cap per response. */
type Builder = {
  select: () => Builder
  in: (column: string, values: string[]) => Builder
  gte: (column: string, value: string) => Builder
  lte: (column: string, value: string) => Builder
  gt: (column: string, value: string) => Builder
  order: (column: string, options?: { ascending?: boolean }) => Builder
  limit: (count: number) => Builder
  range: (from: number, to: number) => Builder
  then: (resolve: (value: FakeResponse) => unknown) => Promise<unknown>
}

function dailyStub(rows: DailyRow[], cap: number, orders: Order[], ranges: number[]): Builder {
  let lower = ''
  let upper = ''
  let offset = 0
  let limit = cap
  const stub: Builder = {
    select: () => stub,
    in: () => stub,
    gt: () => stub,
    gte: (column, value) => { if (column === 'event_date') lower = value; return stub },
    lte: (column, value) => { if (column === 'event_date') upper = value; return stub },
    order: (column, options) => { orders.push([column, options]); return stub },
    limit: (count) => { limit = Math.min(count, cap); return stub },
    range: (from, to) => { offset = from; limit = Math.min(to + 1 - from, cap); ranges.push(from); return stub },
    then: (resolve) => Promise.resolve<FakeResponse>({
      data: rows.filter(row => row.event_date >= lower && row.event_date <= upper).slice(offset, offset + limit),
        error: null,
    }).then(resolve),
  }
  return stub
}

function syncStub(rows: SyncRow[], cap: number, orders: Order[], pages: number[], failOnCall?: number): Builder {
  let names: string[] = []
  let occurredFrom = ''
  let afterId = ''
  let limit = cap
  const stub: Builder = {
    select: () => stub,
    range: () => stub,
    lte: () => stub,
    in: (column, values) => { if (column === 'name') names = values; return stub },
    gte: (column, value) => { if (column === 'occurred_at') occurredFrom = value; return stub },
    gt: (column, value) => { if (column === 'id') afterId = value; return stub },
    order: (column, options) => { orders.push([column, options]); return stub },
    limit: (count) => { limit = Math.min(count, cap); return stub },
    then: (resolve) => {
      pages.push(pages.length + 1)
      if (pages.length === failOnCall) return Promise.resolve<FakeResponse>({ data: null, error: { message: 'page unavailable' } }).then(resolve)
      return Promise.resolve<FakeResponse>({
        data: rows.filter(row => names.includes(row.name)
          && Date.parse(row.occurred_at) >= Date.parse(occurredFrom)
          && (!afterId || row.id > afterId)).slice(0, limit),
        error: null,
      }).then(resolve)
    },
  }
  return stub
}

/** PostgREST-shaped fake client that applies the row cap to every response. */
function mockClient(tables: { daily?: DailyRow[]; sync?: SyncRow[] }, cap = 1000, fail?: { table: string; onCall: number }) {
  const orders = new Map<string, Order[]>()
  const ranges = new Map<string, number[]>()
  const from = vi.fn((table: string) => {
    const tableOrders = orders.get(table) ?? []
    orders.set(table, tableOrders)
    const tableRanges = ranges.get(table) ?? []
    ranges.set(table, tableRanges)
    if (table === 'app_events_daily') return dailyStub(tables.daily ?? [], cap, tableOrders, tableRanges)
    if (table === 'app_events') {
      return syncStub(tables.sync ?? [], cap, tableOrders, tableRanges, fail?.table === table ? fail.onCall : undefined)
    }
    throw new Error(`Unexpected table: ${table}`)
  })
  vi.mocked(createClient).mockResolvedValue({ from } as unknown as Awaited<ReturnType<typeof createClient>>)
  return { from, ordersFor: (table: string) => orders.get(table) ?? [], rangesFor: (table: string) => ranges.get(table) ?? [] }
}

function dailyRow(eventDate: string, eventCount = 2, eventType = 'error'): DailyRow {
  return { event_date: eventDate, event_type: eventType, name: 'synthetic_error', event_count: eventCount, duration_ms_p95: null }
}

function syncRow(index: number, occurredAt: string): SyncRow {
  return {
    id: String(index).padStart(5, '0'),
    occurred_at: occurredAt,
    name: 'sync_result',
    properties: { synced: 1, skipped: 0, blocked_ended_session: 0, pending_before: 2 },
  }
}

describe('health chart fetch window', () => {
  it.each([
    // Sunday UTC is already Monday in Singapore.
    ['Monday', '2026-10-25T17:00:00Z', '2026-10-13', 1],
    ['Sunday', '2026-10-31T17:00:00Z', '2026-10-19', 7],
  ])('fetches all 14 days on %s while comparing calendar weeks', async (_day, now, start, currentDays) => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(now))
    // Include an extra day on either side to exercise both query bounds.
    const rows = Array.from({ length: 16 }, (_, index) => dailyRow(
      new Date(Date.parse(`${start}T00:00:00Z`) + (index - 1) * 86_400_000).toISOString().slice(0, 10),
    ))
    const client = mockClient({ daily: rows, sync: [] })

    const metrics = await getHealthMetrics()

    expect(metrics.daily).toEqual(rows.slice(1, 15).map(row => ({
      date: row.event_date, events: 2, errors: 2,
    })))
    expect(metrics.eventCount.current).toBe(currentDays * 2)
    expect(metrics.eventCount.previous).toBe(14)
    expect(metrics.errorRate).toEqual({ current: 100, previous: 100, delta: 0 })
    expect(client.ordersFor('app_events_daily')[0]).toEqual(['event_date', { ascending: true }])
  })
})

describe('health reads past the API row cap', () => {
  it('counts every sync attempt in the window instead of the first page', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-25T17:00:00Z'))
    const sync = Array.from({ length: 1500 }, (_, index) => syncRow(index, '2026-10-26T10:00:00.000Z'))
    const client = mockClient({ daily: [], sync })

    const metrics = await getHealthMetrics()

    expect(metrics.syncAttempts.current).toBe(1500)
    expect(metrics.syncTotals).toEqual({ synced: 1500, skipped: 0, blockedEndedSession: 0, pendingBefore: 3000 })
    // Three requests: 1,000 + 500 + the empty page that proves the scan finished.
    expect(client.from.mock.calls.filter(([table]) => table === 'app_events')).toHaveLength(3)
    expect(client.ordersFor('app_events')[0]).toEqual(['id', { ascending: true }])
  })

  it('counts every daily aggregate row past the cap', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-25T17:00:00Z'))
    const daily = Array.from({ length: 1200 }, (_, index) => dailyRow('2026-10-26', index < 1200 ? 2 : 0))
    const client = mockClient({ daily, sync: [] })

    const metrics = await getHealthMetrics()

    expect(metrics.eventCount.current).toBe(2400)
    expect(metrics.daily.at(-1)).toEqual({ date: '2026-10-26', events: 2400, errors: 2400 })
    expect(client.rangesFor('app_events_daily')).toEqual([0, 1000, 1200])
  })

  it('fails rather than reporting a truncated page', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-25T17:00:00Z'))
    const sync = Array.from({ length: 1500 }, (_, index) => syncRow(index, '2026-10-26T10:00:00.000Z'))
    mockClient({ daily: [], sync }, 1000, { table: 'app_events', onCall: 2 })

    await expect(getHealthMetrics()).rejects.toThrow('getHealthMetrics sync: page unavailable')
  })
})
