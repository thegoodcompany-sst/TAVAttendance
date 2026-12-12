'use client'

import { useMemo, useState } from 'react'
import { Search } from 'lucide-react'
import { matchingStudents, type DirectoryEntry } from '@/lib/student-directory'

export function useStudentSearch(students: DirectoryEntry[]) {
  const [query, setQuery] = useState('')
  const filtered = useMemo(() => matchingStudents(students, query, ''), [students, query])

  return { filtered, query, setQuery }
}

export function StudentSearch({ query, setQuery }: { query: string; setQuery: (value: string) => void }) {
  return (
    <div className="sticky top-0 z-10 -mt-2 bg-surface py-2">
      <Search size={18} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
      <input
        type="search"
        aria-label="Search students by name, school or year"
        placeholder="Search by name, school or year"
        className="field pl-10"
        value={query}
        onChange={event => setQuery(event.target.value)}
      />
    </div>
  )
}
