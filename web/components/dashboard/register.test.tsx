import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { CheckInHistory } from './attendance-chart'
import { ClassTile } from './class-tile'
import { RegisterSummary } from './register'

vi.mock('@/lib/queries/analytics', () => ({ getDailyAttendance: vi.fn() }))
vi.mock('@/app/actions/sessions', () => ({ updateSessionNote: vi.fn() }))

const counts = { presentCount: 2, lateCount: 1, absentCount: 1, notHereCount: 0 }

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
