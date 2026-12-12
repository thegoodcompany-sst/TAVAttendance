import { notFound } from 'next/navigation'
import { getStudentConsent } from '@/lib/queries/pdpa'
import { getStudentNfcBinding } from '@/lib/queries/nfc'
import { classSummaryFromHistory, getStudent, getStudentResults, getStudentYearHistory } from '@/lib/queries/students'
import { isFeatureEnabled } from '@/lib/feature-flags'
import { StatusBadge } from '@/components/status-badge'
import { Avatar } from '@/components/dashboard/avatar'
import { StudentsBackLink } from '../back-link'
import { PdpaPanel } from './pdpa-panel'
import { NfcPanel } from './nfc-panel'

export const metadata = { title: 'Student profile' }
export const dynamic = 'force-dynamic'

const markedTime = new Intl.DateTimeFormat('en-SG', {
  hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Singapore',
})

function AttendanceRate({ pct }: { pct: number | null }) {
  if (pct === null) return <span className="text-muted-foreground">—</span>
  const color = pct >= 80 ? 'text-emerald-800' : pct >= 60 ? 'text-amber-800' : 'text-rose-800'
  return <span className={`text-base font-bold ${color}`}>{pct}%</span>
}

async function arrivalCard(id: string) {
  if (!(await isFeatureEnabled('nfc_sign_in'))) return undefined
  return getStudentNfcBinding(id)
}

export default async function StudentDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const [student, yearHistory, results, consent, binding] = await Promise.all([
    getStudent(id),
    getStudentYearHistory(id),
    getStudentResults(id),
    getStudentConsent(id),
    arrivalCard(id),
  ])

  if (!student) notFound()

  const classSummary = classSummaryFromHistory(yearHistory)
  const recentRecords = yearHistory.slice(0, 50)

  return (
    <div className="page-stack wrap-anywhere">
      <StudentsBackLink />

      <header className="flex flex-wrap items-center gap-4">
        <div aria-hidden><Avatar name={student.full_name} size="lg" /></div>
        <div className="min-w-0 flex-[1_1_12rem]">
          <h1 className="font-display text-2xl font-bold tracking-tight text-brand-ink sm:text-3xl">{student.full_name}</h1>
          {(student.school || student.year_of_study) && (
            <p className="mt-1 text-sm text-muted-foreground">
              {[student.school, student.year_of_study].filter(Boolean).join(' · ')}
            </p>
          )}
        </div>
        {results.length > 0 && (
          <dl className="flex flex-wrap gap-x-6 gap-y-2">
            {results.map(({ subject, grade }) => (
              <div key={subject}>
                <dt className="text-sm text-muted-foreground">{subject}</dt>
                <dd className="font-display text-lg font-bold text-brand-ink">{grade}</dd>
              </div>
            ))}
          </dl>
        )}
      </header>

      {student.notes && (
        <section className="panel panel-body">
          <h2 className="section-title">Notes</h2>
          <p className="mt-1 text-sm whitespace-pre-wrap">{student.notes}</p>
        </section>
      )}

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-5">
          <section className="panel @container overflow-hidden">
            <div className="panel-head">
              <h2 className="section-title">Attendance by class</h2>
              <span className="text-sm text-muted-foreground">Last 12 months</span>
            </div>
            {classSummary.length === 0 ? (
              <p className="empty-state">No attendance records in the last 12 months.</p>
            ) : (
              <table className="data-table tabular-nums">
                <caption className="sr-only">Attendance by class for the last 12 months</caption>
                <thead>
                  <tr>
                    <th scope="col">Class</th>
                    {['Sessions', 'Present', 'Late', 'Absent'].map(label => (
                      <th key={label} scope="col" className="hidden text-right @xl:table-cell">{label}</th>
                    ))}
                    <th scope="col" className="text-right">Rate</th>
                  </tr>
                </thead>
                <tbody>
                  {classSummary.map(c => (
                    <tr key={c.classId || c.className}>
                      <th scope="row" className="font-semibold">
                        {c.className}
                        <span className="mt-1 block text-xs font-normal text-muted-foreground @xl:hidden">
                          {c.totalSessions} session{c.totalSessions === 1 ? '' : 's'} · {c.presentCount} present · {c.lateCount} late · {c.absentCount} absent
                        </span>
                      </th>
                      {[c.totalSessions, c.presentCount, c.lateCount, c.absentCount].map((count, i) => (
                        <td key={i} className="hidden text-right @xl:table-cell">{count}</td>
                      ))}
                      <td className="text-right whitespace-nowrap"><AttendanceRate pct={c.attendancePct} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          {recentRecords.length > 0 && (
            <section className="panel @container overflow-hidden">
              <div className="panel-head">
                <h2 className="section-title">Recent records</h2>
                <span className="text-sm text-muted-foreground tabular-nums">
                  {recentRecords.length} of {yearHistory.length}
                </span>
              </div>
              <ul className="max-h-[32rem] divide-y overflow-y-auto text-sm tabular-nums" tabIndex={0} aria-label="Scroll recent attendance records">
                {recentRecords.map(r => (
                  <li key={r.id} className="grid gap-1.5 px-4 py-3 @md:grid-cols-[7rem_minmax(0,1fr)_auto] @md:items-center @md:gap-3">
                    <div className="flex flex-wrap items-baseline gap-x-2 text-muted-foreground">
                      <time dateTime={r.sessionDate}>{r.sessionDate}</time>
                      <time dateTime={r.markedAt} className="text-xs">
                        <span className="sr-only">Marked at </span>{markedTime.format(new Date(r.markedAt))}
                      </time>
                    </div>
                    <span className="font-medium">{r.className}</span>
                    <div><StatusBadge status={r.status} absenceInformed={r.absenceInformed} /></div>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
        <div className="min-w-0 space-y-5">
          {binding !== undefined && <NfcPanel studentId={id} studentName={student.full_name} binding={binding} />}
          <PdpaPanel studentId={id} studentName={student.full_name} consent={consent} />
        </div>
      </div>
    </div>
  )
}
