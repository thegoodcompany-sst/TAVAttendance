'use client'

import { useMemo, useState } from 'react'
import { Link } from '@/components/link'
import { ChevronRight, Search } from 'lucide-react'
import { Avatar } from '@/components/dashboard/avatar'
import { matchingStudents, yearLabel, type DirectoryEntry } from '@/lib/student-directory'

const batchSize = 50
const columns = 'grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 px-4 @2xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_5rem_4.5rem_4rem_1rem] @2xl:px-5'

export function StudentDirectory({ students }: { students: DirectoryEntry[] }) {
  const [search, setSearch] = useState('')
  const [year, setYear] = useState('')
  const [limit, setLimit] = useState(batchSize)
  const years = useMemo(() => Array.from(new Set(students.map(yearLabel)))
    .sort((a, b) => a.localeCompare(b, 'en-SG', { numeric: true })), [students])

  const matches = matchingStudents(students, search, year)

  return (
    <section className="panel @container" aria-label="Student directory">
      <div className="panel-head">
        <label className="relative min-w-0 flex-[1_1_16rem]">
          <span className="sr-only">Search by name or school</span>
          <Search className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground" size={18} aria-hidden />
          <input
            className="field pl-10"
            type="search"
            autoComplete="off"
            placeholder="Name or school"
            value={search}
            onChange={event => { setSearch(event.target.value); setLimit(batchSize) }}
          />
        </label>
        <select
          aria-label="Year of study"
          className="field min-w-0 flex-[1_1_9rem] @lg:max-w-48"
          value={year}
          onChange={event => { setYear(event.target.value); setLimit(batchSize) }}
        >
          <option value="">All years</option>
          {years.map(label => <option key={label}>{label}</option>)}
        </select>
        <span role="status" className="text-sm text-muted-foreground tabular-nums">
          {matches.length > limit
            ? `${limit} of ${matches.length} shown`
            : `${matches.length} student${matches.length === 1 ? '' : 's'}`}
        </span>
      </div>

      {matches.length ? (
        <>
          <div aria-hidden className={`${columns} hidden border-b bg-muted py-2.5 text-xs font-semibold text-muted-foreground @2xl:grid`}>
            <span>Student</span>
            <span>School</span>
            <span>Year</span>
            <span className="text-center">English</span>
            <span className="text-center">Math</span>
          </div>
          <ul className="divide-y text-sm">
            {matches.slice(0, limit).map(({ id, fullName, school, yearOfStudy, grades }) => (
              <li key={id} className="last:rounded-b-2xl">
                <Link
                  href={`/students/${id}`}
                  className={`${columns} group grid rounded-[inherit] py-3 wrap-anywhere hover:bg-brand-soft focus-visible:bg-brand-soft`}
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <div aria-hidden><Avatar name={fullName} size="sm" /></div>
                    <div className="min-w-0">
                      <span className="font-semibold text-brand-ink group-hover:text-brand">{fullName}</span>
                      <div className="text-sm text-muted-foreground @2xl:hidden">
                        {[school, yearOfStudy].filter(Boolean).join(' · ')}
                      </div>
                      {grades && (
                        <div className="mt-1 text-xs tabular-nums @2xl:hidden">
                          {Object.entries(grades).map(([subject, grade]) => `${subject} ${grade}`).join(' · ')}
                        </div>
                      )}
                    </div>
                  </div>
                  <span className="hidden text-muted-foreground @2xl:block">{school || '—'}</span>
                  <span className="hidden @2xl:block">{yearOfStudy || '—'}</span>
                  {(['English', 'Math'] as const).map(subject => (
                    <span key={subject} className="hidden text-center font-medium tabular-nums @2xl:block">
                      <span className="sr-only">{subject} </span>{grades?.[subject] || '—'}
                    </span>
                  ))}
                  <ChevronRight aria-hidden size={16} className="text-muted-foreground group-hover:text-brand" />
                </Link>
              </li>
            ))}
          </ul>
          {limit < matches.length && (
            <div className="flex justify-center border-t p-3">
              <button className="btn btn-secondary" onClick={() => setLimit(limit + batchSize)}>
                Show {Math.min(batchSize, matches.length - limit)} more
              </button>
            </div>
          )}
        </>
      ) : (
        <div className="empty-state">
          <p>No students match these filters.</p>
          <button className="btn btn-ghost mt-2" onClick={() => { setSearch(''); setYear(''); setLimit(batchSize) }}>
            Clear filters
          </button>
        </div>
      )}
    </section>
  )
}
