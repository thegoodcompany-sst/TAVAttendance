'use client'

import { useOptimistic, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Pencil } from 'lucide-react'
import { deactivateStudent, deleteStudentResult, saveStudentResult, updateStudent } from '@/app/actions/mobile'
import { DeactivateButton } from './deactivate-button'
import { useActionFeedback } from '@/components/use-action-feedback'
import { NricWarning } from '@/components/nric-warning'
import type { StudentResult } from '@/lib/queries/students'

const grades = ['AL1', 'AL2', 'AL3', 'AL4', 'AL5', 'AL6', 'AL7', 'AL8', 'A1', 'A2', 'B3', 'B4', 'C5', 'C6', 'D7', 'E8', 'F9']

type Student = {
  id: string
  full_name: string
  school: string | null
  year_of_study: string | null
  notes: string | null
}

type StudentDetailProps = {
  student: Student
  initialResults: StudentResult[]
  isAdmin: boolean
}

export function StudentDetailActions({ student, initialResults, isAdmin }: StudentDetailProps) {
  const router = useRouter()
  const [editing, setEditing] = useState(false)
  const [results, setResults] = useOptimistic(new Map(initialResults.map(result => [result.subject, result.grade])))
  const [saving, setSaving] = useState<'grade' | 'record' | 'deactivate'>('record')
  const { pending: isPending, error, run, clearError } = useActionFeedback(
    'We couldn’t confirm the change. Check the student record before trying again.',
  )

  function saveStudent(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setSaving('record')
    run(async () => {
      const result = await updateStudent(student.id, {
        fullName: String(form.get('fullName')),
        school: String(form.get('school')),
        yearOfStudy: String(form.get('yearOfStudy')),
        notes: String(form.get('notes')),
      })
      if (!result.error) setEditing(false)
      return result
    })
  }

  function changeGrade(subject: StudentResult['subject'], grade: string) {
    setSaving('grade')
    run(async () => {
      setResults(new Map(results).set(subject, grade))
      return grade
        ? saveStudentResult(student.id, subject, grade)
        : deleteStudentResult(student.id, subject)
    })
  }

  function deactivate() {
    setSaving('deactivate')
    run(async () => {
      const result = await deactivateStudent(student.id)
      if (!result.error) router.replace('/mobile/students')
      return result
    })
  }

  return (
    <div className="space-y-4">
      <section className="panel panel-body">
        <h2 className="section-title">Current grades</h2>
        <p className="mt-1 text-sm text-muted-foreground" role="status">
          {isPending && saving === 'grade' ? 'Saving grade…' : 'Changes save immediately.'}
        </p>
        <div className="mt-4 grid grid-cols-2 gap-3">
          {(['Math', 'English'] as const).map(subject => (
            <label key={subject} className="min-w-0">
              <span className="field-label">{subject}</span>
              <select
                value={results.get(subject) ?? ''}
                onChange={event => changeGrade(subject, event.target.value)}
                disabled={isPending}
                className="field"
              >
                <option value="">No grade</option>
                {grades.map(grade => <option key={grade}>{grade}</option>)}
              </select>
            </label>
          ))}
        </div>
      </section>

      {isAdmin && (editing ? (
        <form onSubmit={saveStudent} className="panel panel-body space-y-4">
          <h2 className="section-title">Edit student</h2>
          <fieldset disabled={isPending} className="grid min-w-0 gap-4 sm:grid-cols-2">
            <label className="col-span-full">
              <span className="field-label">Full name</span>
              <input className="field" name="fullName" defaultValue={student.full_name} required />
            </label>
            <label>
              <span className="field-label">School</span>
              <input className="field" name="school" defaultValue={student.school ?? ''} />
            </label>
            <label>
              <span className="field-label">Year of study</span>
              <input className="field" name="yearOfStudy" defaultValue={student.year_of_study ?? ''} />
            </label>
            <div className="col-span-full">
              <label htmlFor="student-notes" className="field-label">Notes</label>
              <textarea
                id="student-notes"
                aria-describedby="nric-warning"
                className="field"
                name="notes"
                defaultValue={student.notes ?? ''}
                rows={3}
              />
              <NricWarning />
            </div>
          </fieldset>
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => { setEditing(false); clearError() }}
              disabled={isPending}
              className="btn btn-secondary grow"
            >
              Cancel
            </button>
            <button disabled={isPending} className="btn btn-primary grow">{isPending && saving === 'record' ? 'Saving…' : 'Save changes'}</button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => { setEditing(true); clearError() }}
            disabled={isPending}
            className="btn btn-secondary grow"
          >
            <Pencil size={16} aria-hidden="true" /> Edit student
          </button>
          <DeactivateButton kind="student" name={student.full_name} disabled={isPending} onConfirm={deactivate} />
        </div>
      ))}
      {isPending && saving === 'deactivate' && <p role="status">Deactivating student…</p>}
      {error && <p role="alert" className="notice notice-error">{error}</p>}
    </div>
  )
}
