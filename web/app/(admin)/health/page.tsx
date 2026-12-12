import { notFound } from 'next/navigation'
import { PageHeader } from '@/components/dashboard/page-header'
import { KpiTile } from '@/components/dashboard/kpi-tile'
import { TrendChart } from '@/components/dashboard/trend-chart'
import { isFeatureEnabled } from '@/lib/feature-flags'
import { getWeeklyAttendanceTrend } from '@/lib/queries/analytics'
import { getHealthMetrics } from '@/lib/queries/health'
import { attendanceDate } from '@/lib/queries/attendance'
import { addDays, weekStartOf } from '@/lib/date'
import { cn } from '@/lib/utils'

export const metadata = { title: 'App health' }
export const dynamic = 'force-dynamic'

type Status = 'green' | 'amber' | 'red'

function rateStatus(value: number): Status {
  if (value < 1) return 'green'
  if (value >= 5) return 'red'
  return 'amber'
}

function crashStatus(value: number): Status {
  if (value === 0) return 'green'
  if (value >= 3) return 'red'
  return 'amber'
}

function latencyStatus(current: number, delta: number): Status {
  if (current >= 5_000 || delta > 50) return 'red'
  if (current >= 2_000 || delta > 0) return 'amber'
  return 'green'
}

function attendanceStatus(value: number): Status {
  if (value >= 90) return 'green'
  if (value >= 75) return 'amber'
  return 'red'
}

function points(current?: number, previous?: number) {
  if (current == null || previous == null) return undefined
  return Math.round((current - previous) * 10) / 10
}

export default async function HealthPage() {
  if (!(await isFeatureEnabled('analytics'))) notFound()

  const currentWeek = weekStartOf(attendanceDate())
  const previousWeek = addDays(currentWeek, -7)
  const [health, attendance] = await Promise.all([
    getHealthMetrics(),
    getWeeklyAttendanceTrend(2),
  ])
  const currentAttendance = attendance.find(point => point.weekStart === currentWeek)?.attendancePct
  const previousAttendance = attendance.find(point => point.weekStart === previousWeek)?.attendancePct
  const { eventCount, syncAttempts, errorRate, crashes, syncFailureRate, syncTotals } = health
  const hasEvents = eventCount.current > 0
  const hasSync = syncAttempts.current > 0
  const compareEvents = hasEvents && eventCount.previous > 0
  const compareSync = hasSync && syncAttempts.previous > 0
  const syncCounts = [
    ['Synced', syncTotals.synced],
    ['Skipped', syncTotals.skipped],
    ['Blocked by ended sessions', syncTotals.blockedEndedSession],
    ['Pending before sync', syncTotals.pendingBefore],
  ] as const

  return (
    <div className="page-stack">
      <PageHeader title="Health" subtitle="This week so far compared with last week, in Singapore time." />

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <KpiTile
          label="Error rate"
          value={hasEvents ? `${errorRate.current}%` : 'No data'}
          delta={compareEvents ? points(errorRate.current, errorRate.previous) : undefined}
          deltaLabel=" pts"
          status={hasEvents ? rateStatus(errorRate.current) : undefined}
          lowerIsBetter
        />
        <KpiTile
          label="Crashes"
          value={hasEvents ? crashes.current : 'No data'}
          delta={compareEvents ? crashes.current - crashes.previous : undefined}
          deltaLabel=" vs last week"
          status={hasEvents ? crashStatus(crashes.current) : undefined}
          lowerIsBetter
        />
        <KpiTile
          label="Sync failure rate"
          value={hasSync ? `${syncFailureRate.current}%` : 'No data'}
          delta={compareSync ? points(syncFailureRate.current, syncFailureRate.previous) : undefined}
          deltaLabel=" pts"
          status={hasSync ? rateStatus(syncFailureRate.current) : undefined}
          lowerIsBetter
        />
        <KpiTile
          label="Attendance"
          value={currentAttendance == null ? 'No data' : `${currentAttendance}%`}
          delta={points(currentAttendance, previousAttendance)}
          deltaLabel=" pts"
          status={currentAttendance == null ? undefined : attendanceStatus(currentAttendance)}
        />
      </div>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2 className="section-title">Daily app activity</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Staff events over 14 days. The error line includes crashes.
            </p>
          </div>
        </div>
        {health.daily.some(day => day.events > 0) ? (
          <div className="panel-body pb-1">
            <TrendChart daily={health.daily} />
          </div>
        ) : <p className="empty-state">No staff events recorded in the last 14 days.</p>}
      </section>

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.7fr)_minmax(16rem,1fr)]">
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2 className="section-title">Response times</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Highest daily 95th percentile this week and change from last week.
              </p>
            </div>
          </div>
          {health.latencies.length === 0 ? (
            <p className="empty-state">No timed operations recorded.</p>
          ) : (
            <ul className="divide-y divide-border text-sm">
              {health.latencies.map(({ name, current, previous, delta }) => {
                const canCompare = previous > 0 && current > 0
                const status = latencyStatus(current, canCompare ? delta : 0)
                return (
                  <li key={name} className="panel-body flex flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0 flex-1 basis-32 font-medium first-letter:uppercase [overflow-wrap:anywhere]">
                      {name.replaceAll('_', ' ')}
                    </span>
                    <span className="flex flex-wrap items-center justify-end gap-3 tabular-nums">
                      <span className={cn('font-bold', current > 0 && {
                        green: 'text-emerald-800', amber: 'text-amber-800', red: 'text-destructive',
                      }[status])}>
                        {current > 0 ? (
                          <>
                            <span className="sr-only">{{ green: 'Normal', amber: 'Watch', red: 'High' }[status]} response time, </span>
                            {Math.round(current)} ms
                          </>
                        ) : 'No data'}
                      </span>
                      <span className={cn('min-w-16 text-right text-muted-foreground',
                        canCompare && delta > 0 && 'text-destructive',
                        canCompare && delta < 0 && 'text-emerald-800',
                      )}>
                        {canCompare ? `${delta > 0 ? '+' : ''}${delta}%` : '—'}
                      </span>
                    </span>
                  </li>
                )
              })}
            </ul>
          )}
        </section>

        <section className="panel">
          <div className="panel-head">
            <div>
              <h2 className="section-title">Sync outcomes</h2>
              <p className="mt-1 text-sm text-muted-foreground">Reported by devices this week.</p>
            </div>
          </div>
          {hasSync ? (
            <dl className="divide-y divide-border text-sm">
              {syncCounts.map(([label, count]) => (
                <div key={label} className="panel-body flex justify-between gap-3">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="font-bold tabular-nums">{count}</dd>
                </div>
              ))}
            </dl>
          ) : <p className="empty-state">No sync attempts reported this week.</p>}
        </section>
      </div>
    </div>
  )
}
