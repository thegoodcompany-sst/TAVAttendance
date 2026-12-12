import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { createClient } from '@/lib/supabase/server'
import { getHealthMetrics } from '@/lib/queries/health'
import HealthPage from './page'

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))
vi.mock('@/lib/feature-flags', () => ({ isFeatureEnabled: vi.fn(async (flag: string) => flag === 'analytics') }))
vi.mock('@/lib/queries/health', () => ({ getHealthMetrics: vi.fn() }))

afterEach(() => { vi.useRealTimers() })

it('keeps the same Singapore weeks across midnight and the New Year boundary', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2027-01-10T15:59:59Z'))
  const weekly = [
    { week_start: '2026-12-28', attended: 10, total: 10 },
    { week_start: '2027-01-04', attended: 7, total: 10 },
  ]
  const rpc = vi.fn().mockImplementation(async () => {
    vi.setSystemTime(new Date('2027-01-10T16:00:00Z'))
    return { data: { weekly, monthly: [] }, error: null }
  })
  vi.mocked(createClient).mockResolvedValue({ rpc } as unknown as Awaited<ReturnType<typeof createClient>>)
  const none = { current: 0, previous: 0, delta: 0 }
  vi.mocked(getHealthMetrics).mockResolvedValue({
    eventCount: none, errorRate: none, crashes: none, syncAttempts: none, syncFailureRate: none,
    latencies: [], daily: [], syncTotals: { synced: 0, skipped: 0, blockedEndedSession: 0, pendingBefore: 0 },
  })

  const html = renderToStaticMarkup(await HealthPage())
  expect(rpc).toHaveBeenCalledWith('get_attendance_trends', {
    p_today: '2027-01-10', p_weeks: 2, p_monthly: false,
  })
  expect(html).toContain('70%')
  expect(html).toContain('30 pts')
  expect(html).toContain('No sync attempts')
})
