import { Link } from '@/components/link'
import { notFound } from 'next/navigation'
import { ChevronRight, ClipboardCheck, Pencil, Users } from 'lucide-react'
import { getMobileClass, getMobileProfile } from '@/lib/mobile-queries'
import { formatScheduleTime, todayInTz } from '@/lib/date'
import { PageHeader } from '@/components/dashboard/page-header'
import { MobileBackLink } from '@/components/mobile/back-link'
import { SessionDate } from '@/components/mobile/session-date'
import { StartClassButton } from '@/components/mobile/start-class-button'
import { DeactivateClassButton } from '@/components/mobile/deactivate-class-button'

export const metadata = { title: 'Class details' }
export const dynamic = 'force-dynamic'

export default async function MobileClassPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const [result, profile] = await Promise.all([getMobileClass(id), getMobileProfile()])
  if (!result) notFound()

  const { classInfo, sessions } = result
  const isAdmin = profile?.role === 'admin'
  const today = todayInTz()
  const todaySession = sessions.find(session => session.sessionDate === today)
  const schedule = [
    classInfo.scheduleDay || 'Flexible day',
    classInfo.scheduleTime ? formatScheduleTime(classInfo.scheduleTime) : 'Time not set',
    classInfo.durationMinutes && `${classInfo.durationMinutes} min`,
  ].filter(Boolean).join(' · ')

  return (
    <>
      <MobileBackLink href="/mobile/classes">Classes</MobileBackLink>
      <div className="page-stack">
        <PageHeader title={classInfo.name} subtitle={[classInfo.subject, classInfo.level].filter(Boolean).join(' · ')} />
        <section className="panel panel-body space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <h2 className="section-title">Today’s class</h2>
            <span className="text-sm text-muted-foreground"><SessionDate date={today} /></span>
          </div>
          {!classInfo.canOperateTodaySession ? (
            <p className="notice notice-warning">You have read-only access as a recent substitute. You aren’t assigned to today’s session.</p>
          ) : todaySession?.endedAt || todaySession?.startedAt ? (
            <Link href={`/mobile/sessions/${todaySession.id}`} className="btn btn-primary min-h-12 w-full">
              <ClipboardCheck size={18} aria-hidden="true" />
              {todaySession.endedAt ? 'View ended class' : 'Return to today’s roster'}
            </Link>
          ) : (
            <StartClassButton classId={id} />
          )}
          <p className="text-sm text-muted-foreground tabular-nums">Usual schedule · {schedule}</p>
        </section>
        {isAdmin && (
          <div className="flex flex-wrap gap-3">
            <Link href={`/mobile/classes/${id}/students`} className="btn btn-secondary grow">
              <Users size={17} aria-hidden="true" /> Manage students
            </Link>
            <Link href={`/mobile/classes/${id}/edit`} className="btn btn-secondary grow">
              <Pencil size={16} aria-hidden="true" /> Edit class
            </Link>
          </div>
        )}

        <section className="panel">
          <div className="panel-head"><h2 className="section-title">Session register</h2></div>
          {sessions.length === 0 ? (
            <p className="empty-state">No sessions yet.</p>
          ) : (
            <div className="divide-y">
              {sessions.map(session => (
                <Link
                  key={session.id}
                  href={`/mobile/sessions/${session.id}`}
                  className="flex items-center gap-2 px-4 py-4 text-sm last:rounded-b-2xl hover:bg-brand-soft/50 sm:px-5"
                >
                  <span className="flex-1 font-semibold"><SessionDate date={session.sessionDate} /></span>
                  {session.endedAt ? (
                    <span className="text-muted-foreground">Ended</span>
                  ) : session.startedAt ? (
                    <span className="rounded-lg bg-emerald-50 px-2 py-1 font-semibold text-emerald-800">In progress</span>
                  ) : (
                    <span className="text-muted-foreground">Not started</span>
                  )}
                  <ChevronRight size={17} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                </Link>
              ))}
            </div>
          )}
        </section>
        {isAdmin && <DeactivateClassButton classId={id} className={classInfo.name} />}
      </div>
    </>
  )
}
