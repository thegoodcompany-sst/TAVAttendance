import { Link } from '@/components/link'
import { ChevronRight } from 'lucide-react'
import { Avatar } from '@/components/dashboard/avatar'
import { PageHeader } from '@/components/dashboard/page-header'
import { getAdminThreads } from '@/lib/queries/messages'

export const metadata = { title: 'Messages' }
export const dynamic = 'force-dynamic'

const date = new Intl.DateTimeFormat('en-SG', {
  timeZone: 'Asia/Singapore', day: 'numeric', month: 'short', year: 'numeric',
})

export default async function AdminMessagesPage() {
  const threads = await getAdminThreads()
  const unread = threads.reduce((total, thread) => total + thread.unread, 0)

  return (
    <div className="page-stack max-w-4xl">
      <PageHeader title="Messages" />
      <section className="panel">
        <div className="panel-head">
          <h2 className="section-title">Parent conversations</h2>
          {threads.length > 0 && (
            <span className="text-sm font-semibold text-muted-foreground tabular-nums">
              {unread ? `${unread} unread` : 'All caught up'}
            </span>
          )}
        </div>
        {!threads.length && (
          <p className="empty-state">No conversations yet. Messages from parents will appear here.</p>
        )}
        <ul className="divide-y divide-border">
          {threads.map(thread => (
            <li key={`${thread.studentId}:${thread.parentId}`}>
              <Link
                href={`/messages/${thread.studentId}?parentId=${thread.parentId}`}
                className="panel-body group flex items-start gap-3 transition-colors hover:bg-brand-soft sm:gap-4"
              >
                <Avatar name={thread.parentName} />
                <div className="min-w-0 flex-1 space-y-1 text-sm">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
                    <span className="text-base font-bold wrap-anywhere text-brand-ink group-hover:text-brand">
                      {thread.parentName}
                    </span>
                    <time className="text-xs text-muted-foreground tabular-nums" dateTime={thread.sentAt}>
                      {date.format(new Date(thread.sentAt))}
                    </time>
                  </div>
                  <p className="wrap-anywhere text-muted-foreground">About {thread.studentName}</p>
                  <p className={`line-clamp-2 wrap-anywhere sm:line-clamp-1 ${thread.unread ? 'font-semibold text-brand-ink' : 'text-muted-foreground'}`}>
                    {thread.preview}
                  </p>
                </div>
                {thread.unread > 0 ? (
                  <span className="min-w-6 rounded-full bg-brand px-1.5 text-center text-xs leading-6 font-bold text-white tabular-nums">
                    {thread.unread}<span className="sr-only"> unread</span>
                  </span>
                ) : (
                  <ChevronRight size={18} aria-hidden className="self-center text-muted-foreground" />
                )}
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
