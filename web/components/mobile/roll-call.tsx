import { memo, useEffect, useRef, useState, useTransition, type ReactNode } from 'react'
import { Search, X } from 'lucide-react'
import type { MobileRosterEntry } from '@/lib/mobile-queries'
import { attendanceConflict, dismissalConflict, rosterStatusLabel, statusLabel, type AttendanceStatus } from '@/lib/status'

type Feedback = { saving?: string; error?: string }
type Action = () => Promise<{ error: string | null }>

function failureMessage(message: string) {
  if (message === attendanceConflict || message === dismissalConflict) return message
  if (message.includes('NRIC/FIN')) return 'Remove any NRIC or FIN before saving.'
  if (message === 'Not authenticated.') return 'Sign in again to continue.'
  if (/ended session|open session/i.test(message)) return 'This class may have ended. Reload to check the register.'
  return 'Could not confirm the change. Reload to check the register before trying again.'
}

export function useRegisterActions() {
  const [feedback, setFeedback] = useState<Record<string, Feedback>>({})
  const [busy, startTransition] = useTransition()
  const pendingKeys = useRef(new Set<string>())

  function run(key: string, saving: string, action: Action, onSuccess?: () => void) {
    // Another activation can arrive before React disables this row.
    if (feedback[key]?.saving || pendingKeys.current.has(key)) return
    pendingKeys.current.add(key)
    setFeedback(current => ({ ...current, [key]: { saving } }))
    startTransition(async () => {
      let error: string | undefined
      try {
        const result = await action()
        if (result.error) error = failureMessage(result.error)
      } catch {
        error = 'Connection interrupted. Record attendance on paper and check the register once online.'
      } finally {
        pendingKeys.current.delete(key)
      }
      // Each action revalidates the register. Drop the pending label alongside
      // the new server rows, without guessing a timestamp or an arrival status.
      startTransition(() => {
        setFeedback(current => ({ ...current, [key]: { error } }))
        if (!error) onSuccess?.()
      })
    })
  }

  return { feedback, busy, run }
}

const marks = ['present', 'late', 'absent', null] as const
const rowBatch = 50
const colors = {
  present: 'text-emerald-800',
  late: 'text-amber-800',
  absent: 'text-rose-700',
  unmarked: 'text-muted-foreground',
}
const time = new Intl.DateTimeFormat('en-SG', {
  timeZone: 'Asia/Singapore', hour: 'numeric', minute: '2-digit',
})

export function MarkLabel({ entry, saving, board = false }: {
  entry: MobileRosterEntry
  saving?: string
  board?: boolean
}) {
  const label = board ? statusLabel : rosterStatusLabel
  return (
    <span role="status" className={`block text-sm font-semibold ${saving ? 'text-brand' : colors[entry.status ?? 'unmarked']}`}>
      {saving || <>
        {label(entry.status, entry.absenceInformed)}
        {entry.markedAt && !board && <time className="whitespace-nowrap font-normal tabular-nums text-muted-foreground" dateTime={entry.markedAt}>
          {' · '}{time.format(new Date(entry.markedAt))}
        </time>}
      </>}
    </span>
  )
}

function StudentRow<T extends MobileRosterEntry>({ entry, render, error, position, total }: {
  entry: T
  render: (entry: T) => ReactNode
  error?: string
  position: number
  total: number
}) {
  return (
    <li className="scroll-my-28" aria-posinset={position} aria-setsize={total}>
      {render(entry)}
      {error && <p role="alert" className="notice notice-error mx-3 mb-3">{error}</p>}
    </li>
  )
}

const MemoStudentRow = memo(StudentRow) as typeof StudentRow

export function RollCallList<T extends MobileRosterEntry>({ entries, feedback, board = false, children }: {
  entries: T[]
  feedback: Record<string, Feedback>
  board?: boolean
  children: (entry: T) => ReactNode
}) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<AttendanceStatus | 'all'>('all')
  const search = useRef<HTMLInputElement>(null)
  const more = useRef<HTMLButtonElement>(null)
  const [limit, setLimit] = useState(rowBatch)
  const label = board ? statusLabel : rosterStatusLabel
  const counts = { present: 0, late: 0, absent: 0, unmarked: 0 }
  const term = query.trim().toLowerCase()
  let hiddenError = false
  let through = limit
  const visible: T[] = []
  for (const entry of entries) {
    counts[entry.status ?? 'unmarked']++
    const match = (filter === 'all' || filter === entry.status) && (!term || entry.fullName.toLowerCase().includes(term))
    if (match) {
      visible.push(entry)
      if (feedback[entry.studentId]?.error) through = Math.max(through, visible.length)
    } else if (feedback[entry.studentId]?.error) hiddenError = true
  }

  const hasMore = visible.length > through
  useEffect(() => {
    if (!hasMore || !more.current || !('IntersectionObserver' in window)) return
    const observer = new IntersectionObserver(changes => {
      if (changes.at(-1)?.isIntersecting) setLimit(current => Math.max(current, through + 2 * rowBatch))
    }, { rootMargin: '600px' })
    observer.observe(more.current)
    return () => observer.disconnect()
  }, [hasMore, through])

  function reset() {
    setQuery('')
    setFilter('all')
    search.current?.focus()
  }

  return (
    <div>
      <div className="panel grid grid-cols-[1fr_.8fr_1fr_1.35fr] divide-x text-sm" role="group" aria-label="Filter by attendance">
        {marks.map(mark => (
          <button
            key={mark ?? 'unmarked'}
            type="button"
            aria-pressed={filter === mark}
            onClick={() => setFilter(filter === mark ? 'all' : mark)}
            className="min-w-0 px-0.5 py-2.5 font-medium leading-tight first:rounded-l-2xl last:rounded-r-2xl hover:bg-muted aria-pressed:bg-brand-soft aria-pressed:ring-2 aria-pressed:ring-inset aria-pressed:ring-brand"
          >
            <span className={`block text-2xl font-bold tabular-nums ${colors[mark ?? 'unmarked']}`}>{counts[mark ?? 'unmarked']}</span>
            {label(mark)}
          </button>
        ))}
      </div>
      <div className="top-0 z-10 flex flex-wrap items-center gap-2 bg-surface py-3 [@media(min-height:32rem)]:sticky">
        <div className="relative min-w-0 flex-[1_1_12rem]">
          <Search size={18} aria-hidden className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground" />
          <input
            ref={search}
            className="field pr-11 pl-10"
            inputMode="search"
            aria-label="Find a student"
            placeholder="Find a student"
            autoComplete="off"
            value={query}
            onChange={event => setQuery(event.target.value)}
          />
          {query && <button
            type="button"
            aria-label="Clear search"
            onClick={() => { setQuery(''); search.current?.focus() }}
            className="absolute inset-y-0 right-0 grid w-11 place-items-center rounded-lg text-muted-foreground hover:text-brand"
          ><X size={18} aria-hidden /></button>}
        </div>
        {filter !== 'all' && <button type="button" className="btn btn-secondary" onClick={() => setFilter('all')} aria-label={`Clear ${label(filter)} filter`}>
          {label(filter)} <X size={16} aria-hidden />
        </button>}
        <span role="status" className="sr-only">{visible.length} of {entries.length} students</span>
      </div>
      {hiddenError && <p role="alert" className="notice notice-error mb-3">
        A change outside these results needs attention. <button type="button" className="min-h-11 font-bold underline" onClick={reset}>Show all students</button>
      </p>}
      {visible.length === 0 ? (
        <div className="panel empty-state">
          <p>No students match this search or filter.</p>
          <button type="button" className="btn btn-ghost mt-2" onClick={reset}>Show all students</button>
        </div>
      ) : (
        <ul aria-label="Students" className="panel divide-y">
          {visible.slice(0, through).map((entry, index) => (
            <MemoStudentRow
              key={entry.studentId}
              entry={entry}
              render={children}
              error={feedback[entry.studentId]?.error}
              position={index + 1}
              total={visible.length}
            />
          ))}
        </ul>
      )}
      {hasMore && (
        <button ref={more} type="button" className="btn btn-secondary mt-3 w-full" onClick={() => setLimit(entries.length)}>
          Show all {visible.length} students
        </button>
      )}
    </div>
  )
}
