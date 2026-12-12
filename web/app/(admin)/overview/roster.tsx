'use client'

import { Link } from '@/components/link'
import { useSearchParams } from 'next/navigation'
import { useState } from 'react'
import { ChevronRight, Search } from 'lucide-react'
import { StatusBadge } from '@/components/status-badge'
import { Avatar } from '@/components/dashboard/avatar'
import { categories } from '@/components/dashboard/register'
import { cn } from '@/lib/utils'
import type { StudentTodayEntry } from '@/lib/queries/attendance'

const batch = 50
const filters = [{ key: 'all', label: 'All' }, ...categories] as const
const time = new Intl.DateTimeFormat('en-SG', { timeZone: 'Asia/Singapore', hour: 'numeric', minute: '2-digit' })

export function DailyRoster({ roster }: { roster: StudentTodayEntry[] }) {
  const params = useSearchParams()
  const current = filters.find(item => item.key === params.get('status'))?.key ?? 'all'
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(batch)
  const search = query.trim().toLowerCase()
  const counts = { all: 0, present: 0, late: 0, unmarked: 0, absent: 0 }
  const visible = []

  for (const student of roster) {
    if (search && !student.fullName.toLowerCase().includes(search) &&
        !student.classNames.some(name => name.toLowerCase().includes(search))) continue
    const status = student.status ?? 'unmarked'
    counts.all++
    counts[status]++
    if ((current === 'all' || current === status) && visible.length < limit) visible.push(student)
  }

  function select(status: string) {
    window.history.replaceState(null, '', status === 'all' ? '/overview' : `/overview?status=${status}`)
    setLimit(batch)
  }

  const matches = counts[current]
  return (
    <section className="panel" aria-label="Today’s register">
      <div className="panel-head">
        <label className="relative w-full sm:max-w-xs">
          <span className="sr-only">Search by name or class</span>
          <Search size={18} aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground" />
          <input
            className="field pl-10"
            type="search"
            placeholder="Name or class"
            autoComplete="off"
            value={query}
            onChange={e => { setQuery(e.target.value); setLimit(batch) }}
          />
        </label>
        <p className="text-sm text-muted-foreground tabular-nums" role="status">
          {matches > visible.length && `${visible.length} of `}{matches} {matches === 1 ? 'student' : 'students'}
        </p>
        <div className="flex w-full flex-wrap gap-1.5" role="group" aria-label="Attendance status">
          {filters.map(item => (
            <button
              key={item.key}
              type="button"
              aria-pressed={current === item.key}
              onClick={() => select(item.key)}
              className={cn('inline-flex min-h-10 items-center gap-2 rounded-lg px-3 text-sm font-semibold transition-colors',
                current === item.key ? 'bg-brand text-white' : 'bg-muted hover:bg-slate-200')}
            >
              {item.label}
              <span className="tabular-nums">{counts[item.key]}</span>
            </button>
          ))}
        </div>
      </div>
      {visible.length ? (
        <ul className="divide-y">
          {visible.map(student => (
            <li key={student.studentId}>
              <Link
                href={`/students/${student.studentId}`}
                className="flex items-center gap-3 px-4 py-3 text-sm hover:bg-slate-50 focus-visible:-outline-offset-3 sm:px-5"
              >
                <Avatar name={student.fullName} className="max-sm:hidden" />
                <div className="min-w-0 flex-1">
                  <p className="font-bold">{student.fullName}</p>
                  <p className="mt-0.5 text-muted-foreground">{student.classNames.join(' · ')}</p>
                </div>
                <div className="flex max-w-[45%] flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-6">
                  <StatusBadge status={student.status} />
                  <span className="text-right text-xs text-muted-foreground tabular-nums sm:w-32 sm:text-sm">
                    {student.markedAt && student.status && <time dateTime={student.markedAt}>Marked {time.format(new Date(student.markedAt))}</time>}
                  </span>
                </div>
                <ChevronRight size={17} aria-hidden="true" className="shrink-0 text-muted-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <div className="empty-state">
          <p>{search ? 'No matching students.' : 'No students with this status.'}</p>
          <button type="button" className="text-link mt-2 min-h-11" onClick={() => { setQuery(''); select('all') }}>Show all students</button>
        </div>
      )}
      {matches > visible.length && (
        <div className="panel-body border-t text-center">
          <button type="button" className="btn btn-secondary" onClick={() => setLimit(limit + batch)}>
            Show {Math.min(batch, matches - visible.length)} more
          </button>
        </div>
      )}
    </section>
  )
}
