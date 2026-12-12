import { expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { AwardsClient } from './awards-client'

vi.mock('next/navigation', () => ({ useRouter: () => ({}) }))
vi.mock('@/app/actions/awards', () => ({ giveAward: vi.fn() }))

it('shows the award month and keeps the other award available for the same student', () => {
  const candidate = { studentId: 'a', studentName: 'Example', attendancePct: 100, lateCount: 0, totalSessions: 30 }
  const html = renderToStaticMarkup(
    <AwardsClient
      period="2026-12"
      periods={['2027-01', '2026-12']}
      byAttendance={[candidate]}
      byPunctuality={[candidate]}
      given={[{
        id: '1', studentId: 'a', studentName: 'Example',
        awardType: 'perfect_attendance', awardedAt: '2026-12-10',
      }]}
    />,
  )
  expect(html).toContain('all-time attendance')
  expect(html).toContain('Give award for punctuality to Example for December 2026')
  expect(html).not.toContain('Give award for perfect attendance')
  expect(html).toContain('January 2027')
})
