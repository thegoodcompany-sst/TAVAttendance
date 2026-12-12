import { Link } from '@/components/link'
import { ChevronRight } from 'lucide-react'
import type { SessionSummary } from '@/lib/queries/attendance'
import { formatScheduleTime } from '@/lib/date'
import { categories, RegisterStrip } from './register'
import { SessionNote } from './session-note'

export function ClassTile({ session, showNotes }: { session: SessionSummary; showNotes: boolean }) {
  const arrived = session.presentCount + session.lateCount
  const { sessionId, className, scheduleTime, totalEnrolled, closed } = session
  const recorded = arrived + session.absentCount
  const changed = recorded > totalEnrolled
  const state = closed ? 'Closed' : changed ? 'Check register'
    : session.notHereCount > 0 ? `${session.notHereCount} not here yet`
    : totalEnrolled ? 'All marked' : 'No enrolments'
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center first:rounded-t-2xl last:rounded-b-2xl">
      <Link
        href={`/mobile/sessions/${sessionId}`}
        className="group flex min-h-20 min-w-0 items-center gap-2 px-4 py-4 transition-colors hover:bg-brand-soft/50 focus-visible:-outline-offset-3 sm:gap-4 sm:px-5"
      >
        <div className="min-w-0 flex-1">
          <h3 className="font-bold leading-snug tracking-tight group-hover:text-brand">{className}</h3>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs text-muted-foreground sm:text-sm">
            {scheduleTime && <time dateTime={scheduleTime} className="tabular-nums">{formatScheduleTime(scheduleTime)}</time>}
            <span>{state}</span>
          </div>
        </div>
        <div className="w-[4.5rem] shrink-0 space-y-1.5 text-right sm:w-28">
          <p className="text-sm font-bold tabular-nums">
            {arrived}<span className="font-medium text-muted-foreground">{!changed && `/${totalEnrolled}`} here</span>
          </p>
          <RegisterStrip counts={session} size={Math.max(totalEnrolled, recorded)} compact />
          <span className="sr-only">{categories.map(c => `${session[c.field]} ${c.label}`).join(', ')}</span>
        </div>
        <ChevronRight size={18} className="hidden shrink-0 text-muted-foreground group-hover:text-brand sm:block" aria-hidden="true" />
        <span className="sr-only">{closed ? 'View' : 'Open'} register</span>
      </Link>
      {showNotes && <SessionNote sessionId={sessionId} classTitle={className} note={session.notes} />}
    </li>
  )
}
