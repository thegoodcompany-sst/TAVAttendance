'use client'

import { useState } from 'react'
import { setClassEnrollment } from '@/app/actions/mobile'
import type { StudentRow } from '@/lib/queries/students'
import { StudentSearch, useStudentSearch } from './student-search'

type EnrollmentProps = {
  classId: string
  students: StudentRow[]
  initialEnrolledIds: string[]
}

export function EnrollmentList({ classId, students, initialEnrolledIds }: EnrollmentProps) {
  const { filtered, query, setQuery } = useStudentSearch(students)
  const [enrolled, setEnrolled] = useState(() => new Set(initialEnrolledIds))
  const [busy, setBusy] = useState(new Set<string>())
  const [errors, setErrors] = useState<Record<string, string | null>>({})

  async function toggle(studentId: string) {
    const nextValue = !enrolled.has(studentId)
    setBusy(current => new Set(current).add(studentId))
    setErrors(current => ({ ...current, [studentId]: null }))
    try {
      const { error } = await setClassEnrollment(classId, studentId, nextValue)
      if (error) {
        setErrors(current => ({ ...current, [studentId]: error }))
        return
      }
      setEnrolled(current => {
        const next = new Set(current)
        if (nextValue) next.add(studentId)
        else next.delete(studentId)
        return next
      })
    } catch {
      setErrors(current => ({ ...current, [studentId]: 'Couldn’t confirm enrolment. Refresh to check before trying again.' }))
    } finally {
      setBusy(current => {
        const next = new Set(current)
        next.delete(studentId)
        return next
      })
    }
  }

  if (!students.length) return <p className="panel empty-state">No active students available to enrol.</p>

  return (
    <div className="space-y-2">
      <StudentSearch query={query} setQuery={setQuery} />
      <div className="panel">
        <p className="panel-head text-sm font-semibold tabular-nums" role="status">
          {enrolled.size} student{enrolled.size === 1 ? '' : 's'} enrolled
        </p>
        <div className="divide-y">
          {filtered.map(student => {
            const saving = busy.has(student.id)
            const selected = enrolled.has(student.id)
            return (
              <div key={student.id}>
                <label className="flex min-h-16 cursor-pointer items-center gap-3 rounded-xl px-4 py-3 hover:bg-brand-soft/50 sm:px-5">
                  <input
                    type="checkbox"
                    checked={saving ? !selected : selected}
                    disabled={saving}
                    onChange={() => toggle(student.id)}
                    className="size-5 shrink-0 scroll-mt-20 accent-brand"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold">{student.fullName}</span>
                    <span className="block text-sm text-muted-foreground">
                      {[student.school, student.yearOfStudy].filter(Boolean).join(' · ') || 'No school details'}
                    </span>
                  </span>
                  {saving && <span className="text-sm text-muted-foreground" role="status">Saving…</span>}
                </label>
                {errors[student.id] && <p role="alert" className="notice notice-error mx-4 mb-3">{errors[student.id]}</p>}
              </div>
            )
          })}
          {filtered.length === 0 && <p role="status" className="empty-state">No students match your search.</p>}
        </div>
      </div>
    </div>
  )
}
