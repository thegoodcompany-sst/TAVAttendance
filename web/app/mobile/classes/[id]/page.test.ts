import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { getMobileClass, getMobileProfile, type MobileSession } from '@/lib/mobile-queries'
import MobileClassPage from './page'

vi.mock('@/lib/mobile-queries', () => ({ getMobileClass: vi.fn(), getMobileProfile: vi.fn() }))
vi.mock('@/lib/date', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/date')>(),
  todayInTz: () => '2026-12-10',
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({}) }))
vi.mock('@/app/actions/mobile', () => ({ startTodayClass: vi.fn(), deactivateClass: vi.fn() }))

const scheduled: MobileSession = {
  id: 'today', classId: 'math', sessionDate: '2026-12-10', notes: null, startedAt: null, endedAt: null,
}

async function renderClass(role: 'admin' | 'tutor', canOperate: boolean, sessions: MobileSession[]) {
  vi.mocked(getMobileProfile).mockResolvedValue({ userId: 'staff', role, fullName: 'Teacher' })
  vi.mocked(getMobileClass).mockResolvedValue({
    classInfo: {
      id: 'math', name: 'Sec 2 Math', subject: 'Math', level: 'Sec 2',
      scheduleDay: 'Thursday', scheduleTime: '19:00:00', durationMinutes: 120,
      recurrenceRule: null, recurrenceEndDate: null,
      canManageSessions: role === 'admin', canOperateTodaySession: canOperate,
    },
    sessions,
  })
  return renderToStaticMarkup(await MobileClassPage({ params: Promise.resolve({ id: 'math' }) }))
}

describe('mobile class register', () => {
  it('keeps a recent substitute read-only even with a pre-created session', async () => {
    const page = await renderClass('tutor', false, [scheduled])
    expect(page).toContain('read-only')
    expect(page).not.toContain('Start today')
    expect(page).not.toContain('/mobile/classes/math/edit')
    expect(page).not.toContain('/mobile/classes/math/students')
  })

  it('lets an assigned tutor start an unstarted session', async () => {
    expect(await renderClass('tutor', true, [scheduled])).toContain('Start today')
  })

  it('offers an admin class management and a start action before a session exists', async () => {
    const page = await renderClass('admin', true, [])
    expect(page).toContain('/mobile/classes/math/edit')
    expect(page).toContain('/mobile/classes/math/students')
    expect(page).toContain('Start today')
  })

  it('reopens active and ended sessions without starting them again', async () => {
    const active = { ...scheduled, startedAt: '19:00' }
    const openPage = await renderClass('tutor', true, [active])
    const endedPage = await renderClass('tutor', true, [{ ...active, endedAt: '21:00' }])
    expect(openPage).toContain('Return to today')
    expect(endedPage).toContain('View ended class')
    expect(openPage + endedPage).not.toContain('Start today')
  })
})
