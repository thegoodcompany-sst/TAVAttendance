'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { UserPlus } from 'lucide-react'
import { createStudent } from '@/app/actions/students'
import { NricWarning } from '@/components/nric-warning'

export function NewStudentForm({ returnPath = '/students' }: { returnPath?: string }) {
  const router = useRouter()
  const [consent, setConsent] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (isPending || !consent) return
    const form = new FormData(event.currentTarget)
    const field = (name: string) => String(form.get(name) ?? '')
    setError(null)
    startTransition(async () => {
      try {
        const { error } = await createStudent({
          fullName: field('fullName'),
          dateOfBirth: field('dob') || null,
          yearOfStudy: field('year'),
          school: field('school'),
          notes: field('notes'),
        }, consent)
        if (error) setError(error)
        else {
          router.push(returnPath)
          router.refresh()
        }
      } catch {
        setError('We couldn’t confirm the save. Check the student list before trying again.')
      }
    })
  }

  return (
    <form method="post" onSubmit={handleSubmit} autoComplete="off">
      <fieldset className="min-w-0 space-y-5" disabled={isPending}>
        <div>
          <label className="field-label" htmlFor="fullName">Full name</label>
          <input id="fullName" name="fullName" required className="field" />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="min-w-0">
            <label className="field-label" htmlFor="dob">Date of birth</label>
            <input id="dob" name="dob" type="date" className="field min-w-0" />
          </div>
          <div>
            <label className="field-label" htmlFor="year">Year of study</label>
            <input id="year" name="year" placeholder="e.g. Sec 2" className="field" />
          </div>
        </div>
        <div>
          <label className="field-label" htmlFor="school">School</label>
          <input id="school" name="school" className="field" />
        </div>
        <div>
          <label className="field-label" htmlFor="notes">Notes</label>
          <textarea id="notes" name="notes" rows={3} className="field" aria-describedby="nric-warning" />
          <NricWarning />
        </div>
        <label className="flex cursor-pointer items-start gap-3 rounded-xl bg-brand-soft p-4 text-sm text-brand-ink">
          <input
            type="checkbox"
            required
            checked={consent}
            onChange={e => setConsent(e.target.checked)}
            className="size-5 shrink-0 accent-brand"
          />
          I confirm that a parent or guardian has consented to the collection of this child’s data.
        </label>

        {error && <p role="alert" className="notice notice-error">{error}</p>}

        <button className="btn btn-primary w-full" type="submit" disabled={isPending || !consent}>
          <UserPlus size={17} aria-hidden />
          {isPending ? 'Saving…' : 'Add student'}
        </button>
      </fieldset>
    </form>
  )
}
