'use client'

import { Link } from '@/components/link'
import { ChevronRight } from 'lucide-react'
import type { DirectoryEntry } from '@/lib/student-directory'
import { Avatar } from '@/components/dashboard/avatar'
import { StudentSearch, useStudentSearch } from './student-search'

function studentDetails({ grades, school, yearOfStudy }: DirectoryEntry) {
  if (grades) return Object.entries(grades).map(([subject, grade]) => `${subject} ${grade}`).join(' · ')
  return [school, yearOfStudy].filter(Boolean).join(' · ') || 'No details yet'
}

export function MobileStudentList({ students }: { students: DirectoryEntry[] }) {
  const { filtered, query, setQuery } = useStudentSearch(students)

  if (!students.length) return <p className="panel empty-state">No active students yet.</p>

  return (
    <div className="space-y-2">
      <StudentSearch query={query} setQuery={setQuery} />
      <div className="panel divide-y">
        {filtered.map(student => (
          <Link
            key={student.id}
            href={`/mobile/students/${student.id}`}
            className="group flex scroll-mt-16 items-center gap-3 px-4 py-3 first:rounded-t-2xl last:rounded-b-2xl hover:bg-brand-soft/50 sm:px-5"
          >
            <div aria-hidden="true"><Avatar name={student.fullName} /></div>
            <div className="min-w-0 flex-1">
              <p className="font-semibold group-hover:text-brand">{student.fullName}</p>
              <p className="mt-0.5 text-sm text-muted-foreground">{studentDetails(student)}</p>
            </div>
            <ChevronRight size={18} aria-hidden="true" className="shrink-0 text-muted-foreground group-hover:text-brand" />
          </Link>
        ))}
        {filtered.length === 0 && <p role="status" className="empty-state">No students match your search.</p>}
      </div>
    </div>
  )
}
