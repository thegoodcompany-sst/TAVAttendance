'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Send } from 'lucide-react'
import { inviteUser } from '@/app/actions/invite'
import { useActionFeedback } from '@/components/use-action-feedback'

const ROLES = [
  { value: 'tutor', label: 'Tutor', description: 'Takes attendance for assigned classes.' },
  { value: 'parent', label: 'Parent', description: 'Sees records for linked children.' },
  { value: 'admin', label: 'Admin', description: 'Manages centre records and accounts.' },
] as const

type Role = typeof ROLES[number]['value']

export function InviteForm({ canInviteAdmin = false }: { canInviteAdmin?: boolean }) {
  const router = useRouter()
  const [email, setEmail] = useState('')
  const [fullName, setFullName] = useState('')
  const [role, setRole] = useState<Role>('tutor')
  const [success, setSuccess] = useState<string | null>(null)
  const { pending, error, run } = useActionFeedback(
    'Could not confirm the invite. Check the account list before sending another.',
  )

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    run(async () => {
      setSuccess(null)
      const result = await inviteUser(email.trim(), fullName.trim(), role)
      if (!result.error) {
        setSuccess(`Invite sent to ${email.trim()}`)
        setEmail('')
        setFullName('')
        setRole('tutor')
        router.refresh()
      }
      return result
    })
  }

  return (
    <form onSubmit={handleSubmit} className="panel-body space-y-4 text-sm [overflow-wrap:anywhere]">
      <p className="text-muted-foreground">We’ll email a link to set up a password.</p>
      <div>
        <label className="field-label" htmlFor="fullName">Full name</label>
        <input
          id="fullName"
          required
          pattern=".*\S.*"
          title="Enter a name"
          value={fullName}
          onChange={e => setFullName(e.target.value)}
          className="field"
          disabled={pending}
          autoComplete="off"
        />
      </div>
      <div>
        <label className="field-label" htmlFor="email">Email address</label>
        <input
          id="email"
          type="email"
          required
          value={email}
          onChange={e => setEmail(e.target.value)}
          className="field"
          disabled={pending}
          autoComplete="off"
        />
      </div>
      <fieldset className="min-w-0" disabled={pending}>
        <legend className="field-label">Role</legend>
        <div className="space-y-2">
          {ROLES.filter(({ value }) => value !== 'admin' || canInviteAdmin).map(({ value, label, description }) => (
            <label
              key={value}
              className="flex cursor-pointer items-start gap-3 rounded-xl border border-border p-3 hover:border-brand/50 has-checked:border-brand has-checked:bg-brand-soft"
            >
              <input
                type="radio"
                name="role"
                value={value}
                checked={role === value}
                onChange={() => setRole(value)}
                className="mt-0.5 size-4 shrink-0 accent-brand"
              />
              <span>
                <span className="block font-bold text-brand-ink">{label}</span>
                <span className="text-muted-foreground">{description}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {error && <p className="notice notice-error" role="alert">{error}</p>}
      {success && <p className="notice notice-success" role="status">{success}</p>}
      <button type="submit" className="btn btn-primary w-full" disabled={pending}>
        <Send size={16} aria-hidden="true" />
        {pending ? 'Sending invite…' : 'Send invite'}
      </button>
    </form>
  )
}
