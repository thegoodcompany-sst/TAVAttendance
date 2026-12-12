import { Suspense } from 'react'
import { Link } from '@/components/link'
import { FileText, MessageCircle } from 'lucide-react'
import { Avatar } from '@/components/dashboard/avatar'
import { PageHeader } from '@/components/dashboard/page-header'
import { getParentHome, getParentStudentClassSummary } from '@/lib/parent-queries'

export const metadata = { title: 'My children' }
export const dynamic = 'force-dynamic'

export default async function ParentPage() {
  const children = await getParentHome()
  if (!children) {
    return (
      <div className="panel panel-body space-y-2">
        <h1 className="section-title">Parent portal coming soon</h1>
        <p className="text-sm text-muted-foreground">
          We’re preparing your child’s attendance records. Contact the centre if you need them now.
        </p>
      </div>
    )
  }

  return (
    <div className="page-stack">
      <PageHeader title="My children" />
      {children.length === 0 && (
        <div className="panel empty-state">
          <h2 className="section-title mb-1">No children linked yet</h2>
          <p>Ask the centre to link your child to this account.</p>
        </div>
      )}
      {children.map(child => (
        <section className="panel" key={child.id}>
          <div className="panel-head">
            <div className="flex min-w-0 flex-1 basis-48 items-center gap-3">
              <Avatar name={child.fullName} size="lg" />
              <div className="min-w-0 wrap-anywhere">
                <h2 className="section-title">{child.fullName}</h2>
                {child.yearOfStudy && <p className="text-sm text-muted-foreground">{child.yearOfStudy}</p>}
              </div>
            </div>
            <div className="flex w-full flex-wrap gap-2 sm:w-auto">
              <Link
                href={`/parent/messages/${child.id}`}
                className="btn btn-primary grow"
              >
                <MessageCircle size={17} aria-hidden /> Messages
                <span className="sr-only"> about {child.fullName}</span>
              </Link>
              <Link
                href={`/parent/results/${child.id}`}
                className="btn btn-secondary grow"
              >
                <FileText size={17} aria-hidden /> Result slips
                <span className="sr-only"> for {child.fullName}</span>
              </Link>
            </div>
          </div>
          <Suspense fallback={<p role="status" className="panel-body text-sm text-muted-foreground">Loading attendance…</p>}>
            <ClassAttendance studentId={child.id} />
          </Suspense>
        </section>
      ))}
    </div>
  )
}

async function ClassAttendance({ studentId }: { studentId: string }) {
  const summary = await getParentStudentClassSummary(studentId)
  if (!summary.length) return <p className="empty-state">No attendance recorded yet.</p>

  return (
    <div className="panel-body">
      <h3 className="mb-3 text-sm font-semibold text-muted-foreground">Attendance by class</h3>
      <ul className="space-y-5">
        {summary.map(row => (
          <li key={row.classId}>
            <div className="flex items-baseline justify-between gap-3">
              <span className="font-semibold wrap-anywhere text-brand-ink">{row.className}</span>
              <span className="font-bold text-brand-ink tabular-nums">
                {row.attendancePct == null ? '—' : `${row.attendancePct}%`}
              </span>
            </div>
            {row.attendancePct != null && (
              <div aria-hidden className="my-2 h-2 overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full bg-brand" style={{ width: `${row.attendancePct}%` }} />
              </div>
            )}
            <p className="text-sm text-muted-foreground tabular-nums">
              Attended {row.presentCount + row.lateCount} of {row.totalSessions} {row.totalSessions === 1 ? 'session' : 'sessions'}
              {row.lateCount > 0 && ` · Late ${row.lateCount} ${row.lateCount === 1 ? 'time' : 'times'}`}
            </p>
          </li>
        ))}
      </ul>
    </div>
  )
}
