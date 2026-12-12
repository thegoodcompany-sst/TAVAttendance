'use client'

import { useTransition } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { ChevronRight } from 'lucide-react'
import type { AuditActor, AuditLogEntry, RecentAppEvent } from '@/lib/queries/activity'

const ACTIONS = {
  INSERT: { label: 'Created', style: 'bg-emerald-50 text-emerald-800' },
  UPDATE: { label: 'Edited', style: 'bg-amber-50 text-amber-900' },
  DELETE: { label: 'Deleted', style: 'bg-destructive/5 text-destructive' },
}
const RECORDS: Record<string, string> = {
  attendance_records: 'Attendance',
  classes: 'Classes',
  enrollments: 'Enrolments',
  profiles: 'Accounts',
  sessions: 'Sessions',
  students: 'Students',
}
const PLATFORMS = { ios: 'iOS', android: 'Android', web: 'Web' }
const TYPES = {
  ops: 'Operations', screen_view: 'Screen view', tap: 'Tap',
  error: 'Error', crash: 'Crash', latency: 'Latency',
}

const time = new Intl.DateTimeFormat('en-SG', {
  timeZone: 'Asia/Singapore', day: 'numeric', month: 'short', year: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

function Timestamp({ value }: { value: string }) {
  return (
    <time dateTime={value} className="text-xs tabular-nums text-muted-foreground sm:text-sm">
      {time.format(new Date(value))}
    </time>
  )
}

export function ActivityClient({
  audit,
  actors,
  events,
}: {
  audit: AuditLogEntry[]
  actors: AuditActor[]
  events: RecentAppEvent[]
}) {
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const [pending, startTransition] = useTransition()

  function setFilter(key: string, value?: string) {
    const next = new URLSearchParams(searchParams)
    if (value) next.set(key, value)
    else next.delete(key)
    if (key === 'user' || key === 'table') next.delete('before')
    startTransition(() => router.replace(`${pathname}?${next}`, { scroll: key === 'before' }))
  }

  const currentUser = searchParams.get('user') ?? ''
  const currentTable = searchParams.get('table') ?? ''
  const last = audit.at(-1)
  const earlier = searchParams.has('before')

  return (
    <div className="space-y-6" aria-busy={pending}>
      <p role="status" className="sr-only">{pending ? 'Updating activity…' : ''}</p>
      <section className="panel">
        <header className="panel-head">
          <h2 className="section-title">Record changes</h2>
          <fieldset disabled={pending} className="grid w-full min-w-0 gap-3 sm:grid-cols-2 xl:max-w-lg">
            <label className="min-w-0">
              <span className="field-label">Changed by</span>
              <select className="field" value={currentUser} onChange={e => setFilter('user', e.target.value)}>
                <option value="">All users</option>
                {currentUser && !actors.some(a => a.id === currentUser) && (
                  <option value={currentUser}>Unknown user</option>
                )}
                {actors.map(actor => <option key={actor.id} value={actor.id}>{actor.fullName}</option>)}
              </select>
            </label>
            <label className="min-w-0">
              <span className="field-label">Record type</span>
              <select className="field" value={currentTable} onChange={e => setFilter('table', e.target.value)}>
                <option value="">All records</option>
                {currentTable && !Object.hasOwn(RECORDS, currentTable) && (
                  <option value={currentTable}>{currentTable}</option>
                )}
                {Object.entries(RECORDS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </label>
          </fieldset>
        </header>

        {audit.length === 0 ? (
          <p className="empty-state">{earlier ? 'No older changes.' : 'No matching changes.'}</p>
        ) : (
          <ol className="divide-y divide-border">
            {audit.map(entry => (
              <li key={entry.id} className="grid grid-cols-[1fr_auto] items-center gap-2 px-4 py-3 text-sm sm:px-5 lg:grid-cols-[11rem_1fr_auto] lg:gap-4">
                <Timestamp value={entry.changedAt} />
                <div className="col-span-2 row-start-2 min-w-0 [overflow-wrap:anywhere] lg:col-span-1 lg:row-start-auto">
                  <p><strong>{entry.actorName}</strong> {entry.verb} {entry.entityLabel}</p>
                  {entry.detail && <p className="mt-1 text-muted-foreground">{entry.detail}</p>}
                </div>
                <span className={`rounded-md px-2 py-1 text-xs font-semibold ${ACTIONS[entry.action].style}`}>
                  {ACTIONS[entry.action].label}
                </span>
              </li>
            ))}
          </ol>
        )}

        {(earlier || audit.length === 50) && (
          <div className="flex flex-wrap justify-end gap-2 border-t border-border p-3">
            {earlier && (
              <button className="btn btn-ghost" onClick={() => setFilter('before')} disabled={pending}>
                Latest changes
              </button>
            )}
            {audit.length === 50 && last && (
              <button
                onClick={() => setFilter('before', `${last.changedAt}|${last.id}`)}
                disabled={pending}
                className="btn btn-secondary"
              >
                Older changes <ChevronRight size={16} aria-hidden="true" />
              </button>
            )}
          </div>
        )}
      </section>
      <section className="panel">
        <header className="panel-head">
          <h2 className="section-title">App events</h2>
          <fieldset disabled={pending} className="grid w-full min-w-0 gap-3 sm:grid-cols-2 xl:max-w-lg">
            <label className="min-w-0">
              <span className="field-label">Platform</span>
              <select className="field" value={searchParams.get('platform') ?? ''} onChange={e => setFilter('platform', e.target.value)}>
                <option value="">All platforms</option>
                {Object.entries(PLATFORMS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </label>
            <label className="min-w-0">
              <span className="field-label">Event type</span>
              <select className="field" value={searchParams.get('type') ?? ''} onChange={e => setFilter('type', e.target.value)}>
                <option value="">All types</option>
                {Object.entries(TYPES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </label>
          </fieldset>
        </header>
        {events.length === 0 ? (
          <p className="empty-state">No matching app events. Events are recorded when analytics is on.</p>
        ) : (
          <ol className="divide-y divide-border">
            {events.map(event => (
              <li key={event.id} className="grid items-start gap-1 px-4 py-3 text-sm sm:px-5 lg:grid-cols-[11rem_10rem_1fr] lg:gap-4">
                <Timestamp value={event.occurredAt} />
                <p>{PLATFORMS[event.platform]} · {TYPES[event.eventType]}</p>
                <div className="min-w-0 [overflow-wrap:anywhere]">
                  <p className="font-semibold">{event.name}</p>
                  {Object.keys(event.properties).length > 0 && (
                    <details>
                      <summary className="text-link min-h-11 cursor-pointer py-3">Event details</summary>
                      <pre className="whitespace-pre-wrap rounded-lg bg-muted p-3 text-xs leading-relaxed">
                        {JSON.stringify(event.properties, null, 2)}
                      </pre>
                    </details>
                  )}
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  )
}
