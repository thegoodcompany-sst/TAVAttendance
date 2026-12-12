import { Link } from '@/components/link'
import { ScanLine } from 'lucide-react'
import { AutoRefresh } from '@/components/auto-refresh'
import { RecentAttendance } from '@/components/dashboard/attendance-chart'
import { ClassTile } from '@/components/dashboard/class-tile'
import { PageHeader } from '@/components/dashboard/page-header'
import { RegisterSummary } from '@/components/dashboard/register'
import { formatRegisterDate } from '@/lib/date'
import { attendanceDate, type SessionSummary } from '@/lib/queries/attendance'
import { getStaffDashboard } from '@/lib/queries/dashboard'

export const metadata = { title: 'Today' }

function Classes({ sessions, showNotes }: { sessions: SessionSummary[]; showNotes: boolean }) {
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

export default async function TodayPage() {
  const { counts, sessions, history, showNotes } = await getStaffDashboard()
  return (
    <div className="page-stack">
      <PageHeader title="Today" subtitle={formatRegisterDate(attendanceDate())}>
        <AutoRefresh />
        <Link href="/mobile/sign-in" className="btn btn-primary">
          <ScanLine size={18} aria-hidden="true" /> Open sign-in board
        </Link>
      </PageHeader>
      {counts.totalExpected > 0 && <RegisterSummary counts={counts} />}
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)] xl:gap-6">
        <Classes sessions={sessions} showNotes={showNotes} />
        <RecentAttendance days={history} />
      </div>
    </div>
  )
}
