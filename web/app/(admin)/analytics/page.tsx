import { PageHeader } from '@/components/dashboard/page-header'
import { KpiTile } from '@/components/dashboard/kpi-tile'
import { TrendChart } from '@/components/dashboard/trend-chart'
import { getAttendanceSummary, getAttendanceAnalytics } from '@/lib/queries/analytics'
import { StudentAttendanceTable } from './analytics-client'
import { summariseAttendance } from './summary'

export const metadata = { title: 'Analytics' }
export const dynamic = 'force-dynamic'

export default async function AnalyticsPage() {
  const [summary, { drops, weeklyTrend }] = await Promise.all([
    getAttendanceSummary(),
    getAttendanceAnalytics(),
  ])
  const { classes, students, records, rate } = summariseAttendance(summary)
  const biggestDrops = drops.filter(d => d.delta < 0).slice(0, 8)

  return (
    <div className="page-stack">
      <PageHeader
        title="Analytics"
        subtitle="All-time attendance for active students and classes. Late arrivals count as attended."
      />

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <KpiTile label="Attendance" value={rate == null ? 'No data' : `${rate}%`} accent />
        <KpiTile label="Students" value={students.length} />
        <KpiTile label="Classes" value={classes.length} />
        <KpiTile label="Records" value={records.toLocaleString('en-SG')} />
      </div>

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <section className="panel">
          <div className="panel-head">
            <h2 className="section-title">Weekly attendance</h2>
            <span className="text-sm text-muted-foreground">Last 12 weeks</span>
          </div>
          {weeklyTrend.length ? (
            <div className="panel-body pb-1">
              <TrendChart weekly={weeklyTrend} />
            </div>
          ) : <p className="empty-state">No attendance recorded in the last 12 weeks.</p>}
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2 className="section-title">Attendance by class</h2>
            <span className="text-sm text-muted-foreground">All time</span>
          </div>
          {classes.length === 0 ? <p className="empty-state">No class attendance recorded yet.</p> : (
            <ul
              className="panel-body max-h-80 space-y-5 overflow-y-auto text-sm tabular-nums"
              aria-label="Class attendance rates"
              tabIndex={classes.length > 4 ? 0 : undefined}
            >
              {classes.map(c => (
                <li key={c.id}>
                  <div className="mb-2 flex items-baseline justify-between gap-3">
                    <span className="min-w-0 font-semibold [overflow-wrap:anywhere]">
                      {c.name}{' '}
                      <span className="whitespace-nowrap text-xs font-normal text-muted-foreground">
                        {c.students} {c.students === 1 ? 'student' : 'students'}
                      </span>
                    </span>
                    <strong>{c.rate}%</strong>
                  </div>
                  <div aria-hidden className="h-2 overflow-hidden rounded-full bg-brand-soft">
                    <div className="h-full rounded-full bg-brand" style={{ width: `${c.rate}%` }} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2 className="section-title">Biggest drops this month</h2>
            <p className="mt-1 text-sm text-muted-foreground">Change in percentage points from last month to this month.</p>
          </div>
        </div>
        {biggestDrops.length ? (
          <ul className="grid gap-x-6 px-4 text-sm sm:grid-cols-2 sm:px-5">
            {biggestDrops.map(d => (
              <li key={d.studentId} className="flex items-center justify-between gap-3 py-3 tabular-nums">
                <div className="min-w-0">
                  <p className="font-semibold [overflow-wrap:anywhere]">{d.studentName}</p>
                  <p className="mt-0.5 text-muted-foreground">{d.lastMonthPct}% → {d.thisMonthPct}%</p>
                </div>
                <strong className="shrink-0 text-destructive">{d.delta} pts</strong>
              </li>
            ))}
          </ul>
        ) : (
          <p className="empty-state">
            {drops.length ? 'No attendance rates have fallen since last month.' : 'No students have attendance records in both months yet.'}
          </p>
        )}
      </section>

      <StudentAttendanceTable students={students} />
    </div>
  )
}
