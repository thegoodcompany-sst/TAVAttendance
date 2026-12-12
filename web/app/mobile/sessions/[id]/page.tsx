import { notFound } from 'next/navigation'
import { PageHeader } from '@/components/dashboard/page-header'
import { MobileBackLink } from '@/components/mobile/back-link'
import { RosterClient } from '@/components/mobile/roster-client'
import { todayInTz } from '@/lib/date'
import { isFeatureEnabled } from '@/lib/feature-flags'
import { getMobileSession } from '@/lib/mobile-queries'

export const metadata = { title: 'Class register' }
export const dynamic = 'force-dynamic'

export default async function MobileSessionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const [result, notesEnabled] = await Promise.all([
    getMobileSession(id),
    isFeatureEnabled('session_notes'),
  ])
  if (!result) notFound()

  const { classInfo, session, roster } = result
  const today = todayInTz()
  const date = new Date(session.sessionDate).toLocaleDateString('en-SG', {
    timeZone: 'Asia/Singapore', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
  })
  let readOnlyReason = null
  if (session.endedAt) readOnlyReason = 'Class ended. This register is read-only.'
  else if (session.sessionDate !== today) readOnlyReason = 'Only today’s register can be edited here.'
  else if (!classInfo.canOperateTodaySession) readOnlyReason = 'You have view-only access to this register.'

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <MobileBackLink href={`/mobile/classes/${classInfo.id}`}>{classInfo.name}</MobileBackLink>
        <PageHeader title="Class register" subtitle={`${date} · ${roster.length} student${roster.length === 1 ? '' : 's'}`} />
      </div>
      <RosterClient
        key={session.id}
        sessionId={session.id}
        roster={roster}
        initialNotes={notesEnabled ? (session.notes ?? '') : null}
        readOnlyReason={readOnlyReason}
      />
    </div>
  )
}
