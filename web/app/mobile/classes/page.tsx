import { Link } from '@/components/link'
import { ChevronRight, Plus } from 'lucide-react'
import { PageHeader } from '@/components/dashboard/page-header'
import { formatScheduleTime } from '@/lib/date'
import { getMobileClasses, getMobileProfile } from '@/lib/mobile-queries'

export const metadata = { title: 'Your classes' }
export const dynamic = 'force-dynamic'

export default async function MobileClassesPage() {
  const [classes, profile] = await Promise.all([getMobileClasses(), getMobileProfile()])
  const isAdmin = profile?.role === 'admin'

  return (
    <div className="page-stack">
      <PageHeader title="Your classes" subtitle="Open a class to take attendance.">
        {isAdmin && (
          <Link href="/mobile/classes/new" className="btn btn-primary">
            <Plus size={18} aria-hidden="true" /> Add class
          </Link>
        )}
      </PageHeader>

      <div className="panel divide-y">
        {classes.length === 0 ? (
          <div className="empty-state">
            <h2 className="section-title">No classes yet</h2>
            <p className="mt-1">
              {isAdmin ? 'Add a class to start a register.' : 'Your classes will appear here when an admin assigns you.'}
            </p>
          </div>
        ) : classes.map(cls => (
          <Link
            key={cls.id}
            href={`/mobile/classes/${cls.id}`}
            className="group flex items-center gap-3 px-3 py-4 first:rounded-t-2xl last:rounded-b-2xl hover:bg-brand-soft/50 sm:gap-5 sm:px-5"
          >
            <div className="w-22 shrink-0 rounded-xl bg-brand-soft px-1 py-2 text-center text-brand sm:w-26">
              <p className="text-sm font-bold">{cls.scheduleDay || 'Flexible'}</p>
              <p className="text-xs font-medium tabular-nums">{cls.scheduleTime ? formatScheduleTime(cls.scheduleTime) : 'Time not set'}</p>
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="font-display text-lg leading-tight font-bold tracking-tight group-hover:text-brand">{cls.name}</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                {[cls.subject, cls.level].filter(Boolean).join(' · ') || 'General class'}
              </p>
            </div>
            <ChevronRight size={18} aria-hidden="true" className="shrink-0 text-muted-foreground group-hover:text-brand" />
          </Link>
        ))}
      </div>
    </div>
  )
}
