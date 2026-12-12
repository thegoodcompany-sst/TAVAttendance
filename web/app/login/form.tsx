'use client'

import { ArrowRight } from 'lucide-react'
import { Suspense, useActionState, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { PasswordField } from '@/components/auth/password-field'
import { isDemoEmail } from '@/lib/demo/constants'
import { openDemo, signIn } from '@/app/actions/auth'

function PasswordUpdated() {
  const params = useSearchParams()
  if (params.get('password') !== 'updated') return null
  return <p role="status" className="notice notice-success mb-5">Password saved. Sign in with your new password.</p>
}

export function LoginForm() {
  const [email, setEmail] = useState('')
  const [error, action, signingIn] = useActionState(signIn, null)
  const [, demo, openingDemo] = useActionState(openDemo, null)
  const busy = signingIn || openingDemo

  return (
    <div>
      <Suspense><PasswordUpdated /></Suspense>
      <form action={action} className="space-y-5">
        <div>
          <label className="field-label" htmlFor="email">Email address</label>
          <input
            id="email"
            name="email"
            type="email"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            required
            value={email}
            onChange={e => setEmail(e.target.value)}
            className="field min-h-12"
            placeholder="you@example.com"
          />
        </div>
        <PasswordField
          id="password"
          label="Password"
          required={!isDemoEmail(email)}
          autoComplete="current-password"
        />
        {error && !busy && <p role="alert" className="notice notice-error">{error}</p>}
        <button type="submit" className="btn btn-primary w-full sm:min-h-12" disabled={busy}>
          {signingIn ? 'Signing in…' : 'Sign in'} <ArrowRight size={18} aria-hidden="true" />
        </button>
      </form>
      <form action={demo} className="mt-7 flex flex-wrap items-center justify-between gap-x-3 border-t pt-5 text-sm">
        <span className="text-muted-foreground">Prefer to explore first?</span>
        <button type="submit" className="text-link min-h-11 rounded-md" disabled={busy}>
          {openingDemo ? 'Opening demo…' : 'Try the demo'}
        </button>
      </form>
    </div>
  )
}
