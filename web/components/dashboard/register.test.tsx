import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import TodayPage from '@/app/(admin)/page'
import { CheckInHistory } from './attendance-chart'
import { ClassTile } from './class-tile'
import { RegisterSummary } from './register'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc }) }))
vi.mock('@/lib/queries/attendance', () => ({ attendanceDate: () => '2026-10-22' }))
vi.mock('@/components/auto-refresh', () => ({ AutoRefresh: () => null }))
vi.mock('@/app/actions/sessions', () => ({ updateSessionNote: vi.fn() }))

const counts = { presentCount: 2, lateCount: 1, absentCount: 1, notHereCount: 0 }

it('renders arrivals, classes, notes and recent attendance from one report', async () => {
  rpc.mockResolvedValueOnce({
    error: null,
    data: {
      counts: { ...counts, totalExpected: 4 },
      sessions: [{
        ...counts, sessionId: 'one', className: 'English', scheduleTime: '19:00:00',
        totalEnrolled: 4, closed: false, notes: 'Bring paper',
      }],
      showNotes: true,
      history: [
        { date: '2026-10-12', present: 0, late: 0 },
        { date: '2026-10-15', present: 0, late: 0 },
        { date: '2026-10-19', present: 1, late: 1 },
        { date: '2026-10-22', present: 2, late: 1 },
      ],
    },
  })
  const page = renderToStaticMarkup(await TodayPage())
  expect(rpc.mock.calls).toEqual([['get_staff_dashboard', { p_date: '2026-10-22' }]])
  expect(page).toContain('75%')
  expect(page).toContain('href="/mobile/sessions/one"')
  expect(page).toContain('Bring paper')
  expect(page).toContain('19 Oct, 1 on time, 1 late')
})

it('counts late arrivals, links the four filters and omits a rate for an empty register', () => {
  const filled = renderToStaticMarkup(<RegisterSummary counts={{ ...counts, totalExpected: 4 }} />)
  expect(filled).toContain('75%')
  for (const filter of ['present', 'late', 'absent', 'unmarked']) {
    expect(filled).toContain(`href="/overview?status=${filter}"`)
  }
  const empty = renderToStaticMarkup(<RegisterSummary counts={{
    presentCount: 0, lateCount: 0, absentCount: 0, notHereCount: 0, totalExpected: 0,
  }} />)
  expect(empty).not.toMatch(/NaN|Infinity|\d+%/)
})

it('flags more recorded marks than active enrolments, with a named note button', () => {
  const session = {
    ...counts, sessionId: 'one', className: 'English', scheduleTime: '19:00:00', totalEnrolled: 2,
    closed: false, notes: null,
  }
  const tile = renderToStaticMarkup(<ClassTile session={session} showNotes />)
  expect(tile).toContain('Check register')
  expect(tile).toContain('7:00 PM')
  expect(tile).toContain('Add note for English')
  expect(tile).not.toContain('/2 here')
  const closed = renderToStaticMarkup(<ClassTile session={{ ...session, closed: true }} showNotes={false} />)
  expect(closed).toContain('Closed')
  expect(closed).not.toContain('note for')
})

it('keeps dates, zeroes and late totals available without the visual bars', () => {
  const days = [
    { date: '2026-12-31', present: 0, late: 0 },
    { date: '2027-01-04', present: 2, late: 1 },
  ]
  const chart = renderToStaticMarkup(<CheckInHistory days={days} />)
  expect(chart).toContain('Check-ins by class day')
  expect(chart).toMatch(/2026-12-31.*31 Dec.*>0<.*2027-01-04.*4 Jan.*>2<.*>1<.*>3</)
  expect(renderToStaticMarkup(<CheckInHistory days={days.slice(0, 1)} />)).toContain('No check-ins recorded')
})
