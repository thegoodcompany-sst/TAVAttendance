import { Link } from '@/components/link'
import { ScanLine } from 'lucide-react'
import { AutoRefresh } from '@/components/auto-refresh'
import { RecentAttendance } from '@/components/dashboard/attendance-chart'
import { ClassTile } from '@/components/dashboard/class-tile'
import { PageHeader } from '@/components/dashboard/page-header'
import { RegisterSummary } from '@/components/dashboard/register'
import { formatRegisterDate } from '@/lib/date'
import { attendanceDate, getTodayRosterCounts, getTodaySessions } from '@/lib/queries/attendance'
import { isFeatureEnabled } from '@/lib/feature-flags'

export const metadata = { title: 'Today' }

async function Arrivals() {
  const counts = await getTodayRosterCounts()
  return counts.totalExpected ? <RegisterSummary counts={counts} /> : null
}

async function Classes() {
  const [sessions, showNotes] = await Promise.all([getTodaySessions(), isFeatureEnabled('session_notes')])
  return (
    <section className="panel" aria-labelledby="classes">
      <div className="panel-head">
        <h2 id="classes" className="section-title">Today’s classes</h2>
        <Link href="/mobile/classes" className="text-link inline-flex min-h-10 items-center rounded-md text-sm">All classes</Link>
      </div>
      {sessions.length > 0 ? (
        <ul className="divide-y">
          {sessions.map(session => <ClassTile key={session.sessionId} session={session} showNotes={showNotes} />)}
        </ul>
      ) : (
        <div className="empty-state space-y-2">
          <p className="text-base font-bold text-brand-ink">No sessions yet today</p>
          <p>Open the sign-in board to prepare scheduled classes, or start one from All classes.</p>
        </div>
      )}
    </section>
  )
}

export default function TodayPage() {
  return (
    <div className="page-stack">
      <PageHeader title="Today" subtitle={formatRegisterDate(attendanceDate())}>
        <AutoRefresh />
        <Link href="/mobile/sign-in" className="btn btn-primary">
          <ScanLine size={18} aria-hidden="true" /> Open sign-in board
        </Link>
      </PageHeader>
      <Arrivals />
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)] xl:gap-6">
        <Classes />
        <RecentAttendance />
      </div>
    </div>
  )
}
