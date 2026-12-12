'use client'

import { useActionState } from 'react'
import { AuthHeading } from '@/components/auth/shell'
import { PasswordField } from '@/components/auth/password-field'
import { PASSWORD_LENGTH, PASSWORD_REQUIREMENTS } from '@/lib/password'
import { setPassword } from '@/app/actions/auth'

export function SetPasswordForm({ userId, email, name, role }: {
  userId: string
  email?: string
  name?: string
  role?: string
}) {
  const [error, action, pending] = useActionState(setPassword.bind(null, userId), null)
  return (
    <>
      <AuthHeading title="Set your password">You’ll use this password to sign in to TAVA.</AuthHeading>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-2 rounded-xl bg-surface px-4 py-3 text-sm">
        <div className="min-w-0">
          {name && <p className="font-bold">{name}</p>}
          <p className="text-muted-foreground">{email}</p>
        </div>
        {role && ['admin', 'tutor', 'parent'].includes(role) &&
          <span className="rounded-md bg-brand-soft px-2 py-1 text-xs font-semibold text-brand capitalize">{role}</span>}
      </div>
      <form action={action} className="space-y-5">
        <div>
          <PasswordField
            id="password" label="New password" autoComplete="new-password"
            required minLength={PASSWORD_LENGTH} aria-describedby="password-requirements"
          />
          <p id="password-requirements" className="mt-2 text-sm leading-relaxed text-muted-foreground">{PASSWORD_REQUIREMENTS}</p>
        </div>
        <PasswordField id="confirm" label="Confirm password" autoComplete="new-password" required />
        {error && <p role="alert" className="notice notice-error">{error}</p>}
        <button type="submit" className="btn btn-primary w-full sm:min-h-12" disabled={pending}>
          {pending ? 'Saving…' : 'Save password'}
        </button>
      </form>
    </>
  )
}
