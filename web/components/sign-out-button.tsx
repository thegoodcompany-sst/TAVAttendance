'use client'

import { useActionState } from 'react'
import { LogOut } from 'lucide-react'
import { signOut } from '@/app/actions/auth'

export function SignOutButton() {
  const [error, action, pending] = useActionState(signOut, null)
  return (
    <form action={action}>
      <button
        className="inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm font-semibold text-muted-foreground hover:bg-muted hover:text-brand-ink disabled:opacity-60"
        disabled={pending}
      >
        <LogOut size={16} aria-hidden="true" />
        {pending ? 'Signing out…' : 'Sign out'}
      </button>
      {error && <p role="alert" className="max-w-44 text-xs text-destructive">{error}</p>}
    </form>
  )
}
