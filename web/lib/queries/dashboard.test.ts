import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createClient } from '@/lib/supabase/server'
import { getStaffDashboard } from './dashboard'

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-21T16:01:00Z'))
})
afterEach(() => vi.useRealTimers())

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

const marks = { presentCount: 1, lateCount: 0, absentCount: 0, notHereCount: 0 }
const counts = { ...marks, totalExpected: 1 }
const session = {
  ...marks, sessionId: 'a', className: 'English', scheduleTime: '19:00:00', closed: false,
  totalEnrolled: 1, notes: null,
}
const history = ['2026-10-12', '2026-10-15', '2026-10-19', '2026-10-22']
  .map((date, index) => ({ date, present: index === 3 ? 1 : 0, late: 0 }))
const report = { counts, sessions: [session], history, showNotes: false }

describe('staff dashboard', () => {
  it('fetches one Singapore report, preserving schedule, name and ID order with unscheduled classes last', async () => {
    const requests = fixture({
      ...report, showNotes: true,
      sessions: [
        { ...session, sessionId: 'unscheduled', scheduleTime: '' },
        { ...session, sessionId: 'later', scheduleTime: '20:00:00' },
        { ...session, sessionId: 'math', className: 'Math' },
        { ...session, sessionId: 'b', closed: true },
        { ...session, presentCount: 2, notes: 'Bring paper' },
      ],
      history: [...history.slice(0, -1), { date: '2026-10-22', present: 6, late: 0 }],
    })
    const dashboard = await getStaffDashboard()
    expect(requests).toEqual([{
      path: '/rest/v1/rpc/get_staff_dashboard', method: 'POST', body: { p_date: '2026-10-22' },
    }])
    expect(dashboard.sessions.map(s => s.sessionId)).toEqual(['a', 'b', 'math', 'later', 'unscheduled'])
    expect(dashboard.sessions[0]).toMatchObject({ totalEnrolled: 1, presentCount: 2, notes: 'Bring paper' })
    expect(dashboard.showNotes).toBe(true)
  })

  it('keeps unscheduled-day sessions even when the chart excludes today', async () => {
    vi.setSystemTime(new Date('2026-10-22T16:01:00Z'))
    fixture(report)
    expect(await getStaffDashboard()).toEqual(report)
  })

  it('accepts a day without sessions or arrivals', async () => {
    const empty = {
      ...report, sessions: [], counts: { ...counts, presentCount: 0, totalExpected: 0 },
      history: history.map(day => ({ ...day, present: 0 })),
    }
    fixture(empty)
    expect(await getStaffDashboard()).toEqual(empty)
  })

  it('surfaces RPC errors without retrying or returning an empty dashboard', async () => {
    const requests = fixture({ message: 'not authorized' }, 403)
    await expect(getStaffDashboard()).rejects.toThrow('getStaffDashboard: not authorized')
    expect(requests).toHaveLength(1)
  })

  it.each([
    ['missing report', null],
    ['invalid note flag', { ...report, showNotes: 'false' }],
    ['malformed counts', { ...report, counts: { ...counts, absentCount: '0' } }],
    ['inconsistent counts', { ...report, counts: { ...counts, totalExpected: 2 } }],
    ['unrecorded late arrival', { ...report, counts: { ...counts, presentCount: 0, lateCount: 1 } }],
    ['unrecorded absence', { ...report, counts: { ...counts, presentCount: 0, absentCount: 1 } }],
    ['arrival in an unmarked register', {
      ...report, sessions: [{ ...session, presentCount: 0, notHereCount: 1 }],
      history: history.map(day => ({ ...day, present: 0 })),
    }],
    ['missing sessions', { ...report, sessions: null }],
    ['roster larger than enrolments', { ...report, sessions: [{ ...session, totalEnrolled: 0 }] }],
    ['invalid schedule', { ...report, sessions: [{ ...session, scheduleTime: '99:99' }] }],
    ['duplicate session', { ...report, sessions: [session, session] }],
    ['negative total', { ...report, sessions: [{ ...session, totalEnrolled: -1 }] }],
    ['incorrect remaining count', { ...report, sessions: [{ ...session, notHereCount: 1 }] }],
    ['note with feature disabled', { ...report, sessions: [{ ...session, notes: 'Bring paper' }] }],
    ['invalid closed flag', { ...report, sessions: [{ ...session, closed: 1 }] }],
    ['incomplete history', { ...report, history: history.slice(1) }],
    ['reversed history', { ...report, history: [...history].reverse() }],
    ['fractional attendance', { ...report, history: [{ ...history[0], late: 0.5 }, ...history.slice(1)] }],
    ['inconsistent history', { ...report, history: history.map(day => ({ ...day, present: 0 })) }],
  ])('rejects %s', async (_, payload) => {
    fixture(payload)
    await expect(getStaffDashboard()).rejects.toThrow('getStaffDashboard: invalid')
  })
})
