import { Link } from '@/components/link'
import { ScanLine } from 'lucide-react'
import { AutoRefresh } from '@/components/auto-refresh'
import { PageHeader } from '@/components/dashboard/page-header'
import { formatRegisterDate } from '@/lib/date'
import { attendanceDate, getTodayRoster } from '@/lib/queries/attendance'
import { DailyRoster } from './roster'

export const metadata = { title: 'Overview' }

export default async function OverviewPage() {
  const roster = await getTodayRoster()
  const today = attendanceDate()

  return (
    <div className="page-stack">
      <PageHeader title="Overview" subtitle={formatRegisterDate(today)}>
        <AutoRefresh />
        <Link href="/mobile/sign-in" className="btn btn-primary">
          <ScanLine size={18} aria-hidden="true" /> Open sign-in board
        </Link>
      </PageHeader>
      {roster.length ? <DailyRoster key={today} roster={roster} /> : (
        <div className="panel empty-state space-y-2">
          <p className="text-base font-bold text-brand-ink">No students on today’s register</p>
          <p>Prepare the sign-in board or check today’s <Link href="/mobile/classes" className="text-link">classes and enrolments</Link>.</p>
        </div>
      )}
    </div>
  )
}
