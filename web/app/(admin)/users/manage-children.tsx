'use client'

import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { linkParentStudent, unlinkParentStudent } from '@/app/actions/parent-links'
import { useActionFeedback } from '@/components/use-action-feedback'

type Student = { id: string; fullName: string }

export function ManageChildren({
  parentId,
  parentName,
  students,
  linkedStudentIds,
}: {
  parentId: string
  parentName: string
  students: Student[]
  linkedStudentIds: string[]
}) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const { pending, error, run } = useActionFeedback(
    'Could not confirm this link. Reload to check access before trying again.',
  )

  const query = search.trim().toLowerCase()
  const matches = open && query ? students.filter(s => s.fullName.toLowerCase().includes(query)) : students
  return (
    <div>
      <button
        type="button"
        onClick={() => { setOpen(!open); setSearch('') }}
        disabled={pending}
        className="btn btn-ghost px-0"
        aria-expanded={open}
        aria-label={`Manage children for ${parentName}`}
      >
        Manage children
        <ChevronDown size={16} aria-hidden="true" className={open ? 'rotate-180' : ''} />
      </button>
      {open && (
        <fieldset className="min-w-0 space-y-2 pb-2" disabled={pending}>
          <legend className="text-muted-foreground">
            {parentName} can see the selected students’ records. Changes save immediately.
          </legend>
          {students.length > 0 && (
            <input
              type="search"
              aria-label="Find a student"
              placeholder="Find a student"
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="field"
            />
          )}
          {error && <p className="notice notice-error" role="alert">{error}</p>}
          {pending && <p className="text-brand" role="status">Saving access…</p>}
          {matches.length === 0 ? (
            <p className="py-2 text-muted-foreground" role="status">
              {students.length ? 'No students match this name.' : 'No active students.'}
            </p>
          ) : (
            <div className="max-h-60 divide-y divide-border overflow-y-auto rounded-xl border border-border bg-white">
              {matches.map(s => {
                const linked = linkedStudentIds.includes(s.id)
                return (
                  <label key={s.id} className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 hover:bg-brand-soft">
                    <input
                      type="checkbox"
                      checked={linked}
                      onChange={() => run(() => linked
                        ? unlinkParentStudent(parentId, s.id)
                        : linkParentStudent(parentId, s.id))}
                      className="size-4 shrink-0 accent-brand"
                    />
                    {s.fullName}
                  </label>
                )
              })}
            </div>
          )}
        </fieldset>
      )}
    </div>
  )
}
