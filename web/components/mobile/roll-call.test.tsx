import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { KioskEntry } from '@/lib/mobile-queries'
import { RollCallList } from './roll-call'
import { RosterClient } from './roster-client'
import { SignInBoard } from './sign-in-board'

vi.mock('@/app/actions/mobile', () => ({}))
vi.mock('@/app/actions/sessions', () => ({}))

const student: KioskEntry = {
  studentId: 'a', fullName: 'Student A', status: null, absenceInformed: null, lateReason: null, markedAt: null,
  sessions: [
    { id: 'one', className: 'First class', closed: false, markedAt: null },
    { id: 'two', className: 'Second class', closed: false, markedAt: null },
  ],
}

describe('class register', () => {
  it('keeps all three marks distinct from clearing and shows notice for an absence', () => {
    const html = renderToStaticMarkup(
      <RosterClient
        sessionId="one"
        roster={[{ ...student, status: 'absent', absenceInformed: false }]}
        initialNotes={null}
        readOnlyReason={null}
      />,
    )
    expect(html).toContain('Mark Student A Present')
    expect(html).toContain('Mark Student A Late')
    expect(html).toContain('Clear Absent for Student A')
    expect(html).toContain('Absent (no notice)')
    expect(html).not.toContain('session-notes')
  })

  it('shows attendance and flagged notes without editing controls when a class has ended', () => {
    const html = renderToStaticMarkup(
      <RosterClient sessionId="one" roster={[student]} initialNotes="" readOnlyReason="Class ended." />,
    )
    expect(html).toContain('Class ended.')
    expect(html).toContain('Not here yet')
    expect(html).toContain('session-notes')
    expect(html).not.toContain('Mark Student A')
    expect(html).not.toContain('End class')
  })
})

describe('sign-in board', () => {
  it('counts the entire board and keeps save errors beyond the first batch accessible', () => {
    const entries = Array.from({ length: 300 }, (_, index) => ({
      ...student, studentId: String(index), fullName: `Student ${index}`, status: index < 50 ? null : 'late' as const,
    }))
    const html = renderToStaticMarkup(<SignInBoard entries={entries} />)
    expect(html).toContain('300 of 300 students')
    expect(html).toContain('>250</span>')
    expect(html).toContain('aria-setsize="300"')
    expect(html).toContain('Show all 300 students')
    expect(html).toContain('Student 49')
    expect(html).not.toContain('Student 50')

    const failed = renderToStaticMarkup(
      <RollCallList entries={entries} board feedback={{ 180: { error: 'Reload this mark' } }}>
        {row => row.fullName}
      </RollCallList>,
    )
    expect(failed).toContain('Student 180')
    expect(failed).toContain('Reload this mark')
  })

  it('keeps arrival separate from correcting an existing mark', () => {
    const html = renderToStaticMarkup(
      <SignInBoard entries={[student, { ...student, studentId: 'b', fullName: 'Student B', status: 'late' }]} />,
    )
    expect(html).toContain('Sign in Student A, First class · Second class')
    expect(html).toContain('Change attendance for Student B')
    expect(html).not.toContain('Sign in Student B')
  })

  it('blocks mixed-session changes and links only to the open register', () => {
    const html = renderToStaticMarkup(<SignInBoard entries={[{ ...student, sessions: [{ ...student.sessions[0], closed: true }, student.sessions[1]] }]} />)
    expect(html).not.toContain('Sign in Student A')
    expect(html).not.toContain('Change attendance for Student A')
    expect(html).not.toContain('href="/mobile/sessions/one"')
    expect(html).toContain('href="/mobile/sessions/two"')
    expect(html).toContain('Open Second class register')
  })
})
