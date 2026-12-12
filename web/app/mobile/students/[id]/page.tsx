import { notFound } from 'next/navigation'
import { Avatar } from '@/components/dashboard/avatar'
import { MobileBackLink } from '@/components/mobile/back-link'
import { SessionDate } from '@/components/mobile/session-date'
import { StudentDetailActions } from '@/components/mobile/student-detail-actions'
import { StatusBadge } from '@/components/status-badge'
import { getMobileProfile } from '@/lib/mobile-queries'
import { classSummaryFromHistory, getStudent, getStudentResults, getStudentYearHistory } from '@/lib/queries/students'

export const metadata = { title: 'Student profile' }
export const dynamic = 'force-dynamic'

export default async function MobileStudentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const [profile, student, yearHistory, results] = await Promise.all([
    getMobileProfile(),
    getStudent(id),
    getStudentYearHistory(id),
    getStudentResults(id),
  ])
  if (!student) notFound()

  const summaries = classSummaryFromHistory(yearHistory)
  const records = yearHistory.slice(0, 12)
  const isAdmin = profile?.role === 'admin'

  return (
    <>
      <MobileBackLink href="/mobile/students">Students</MobileBackLink>
      <div className="page-stack">
        <div className="flex items-center gap-3">
          <div aria-hidden="true"><Avatar name={student.full_name} size="lg" /></div>
          <div className="min-w-0">
            <h1 className="font-display text-2xl leading-tight font-bold tracking-tight sm:text-3xl">{student.full_name}</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {[student.school, student.year_of_study].filter(Boolean).join(' · ') || 'No school details'}
            </p>
          </div>
        </div>
        {student.notes && (
          <div className="rounded-xl bg-brand-soft px-4 py-3 text-sm">
            <h2 className="font-bold">Notes</h2>
            <p className="mt-1 whitespace-pre-wrap">{student.notes}</p>
          </div>
        )}

        <StudentDetailActions student={student} initialResults={results} isAdmin={isAdmin} />

        <section className="panel">
          <div className="panel-head">
            <h2 className="section-title">Attendance by class</h2>
            <span className="text-sm text-muted-foreground">Last 12 months</span>
          </div>
          {summaries.length ? (
            <div className="divide-y">
              {summaries.map(summary => (
                <div key={summary.classId || summary.className} className="panel-body tabular-nums">
                  <div className="flex items-baseline justify-between gap-3">
                    <h3 className="font-semibold">{summary.className}</h3>
                    <span className="shrink-0 text-lg font-bold text-brand">
                      {summary.attendancePct === null ? '—' : `${summary.attendancePct}%`}
                    </span>
                  </div>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {summary.totalSessions} session{summary.totalSessions === 1 ? '' : 's'} · {summary.presentCount} present · {summary.lateCount} late · {summary.absentCount} absent
                  </p>
                </div>
              ))}
            </div>
          ) : (
            <p className="empty-state">No attendance in the last 12 months.</p>
          )}
          {!isAdmin && <p className="border-t px-4 py-3 text-sm text-muted-foreground sm:px-5">Only classes you teach are shown.</p>}
        </section>

        <section className="panel">
          <div className="panel-head"><h2 className="section-title">Recent register</h2></div>
          <div className="divide-y">
            {records.map(record => (
              <div key={record.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 sm:px-5">
                <div className="min-w-0 flex-1 basis-32">
                  <p className="font-semibold">{record.className}</p>
                  <p className="mt-0.5 text-sm text-muted-foreground"><SessionDate date={record.sessionDate} /></p>
                </div>
                <StatusBadge status={record.status} absenceInformed={record.absenceInformed} />
              </div>
            ))}
            {records.length === 0 && <p className="empty-state">No records yet.</p>}
          </div>
        </section>
      </div>
    </>
  )
}
