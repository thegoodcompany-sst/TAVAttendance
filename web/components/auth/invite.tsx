'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { AuthHeading } from './shell'
import { inviteFromUrl, redeemInvite } from '@/lib/invite'

export function InvalidInvite() {
  return (
    <div role="alert">
      <AuthHeading title="This link didn’t work">
        Your link may have expired or already been used. Ask your centre administrator for a new one.
      </AuthHeading>
      <Link href="/login" prefetch={false} className="btn btn-primary">Go to sign in</Link>
    </div>
  )
}

export function Invite({ children }: { children?: React.ReactNode }) {
  const router = useRouter()
  const [state, setState] = useState<'idle' | 'checking' | 'failed'>(children ? 'idle' : 'checking')
  const started = useRef(false)

  useEffect(() => {
    if (started.current) return
    const invite = inviteFromUrl(new URL(window.location.href))
    if (!invite && children) return
    started.current = true
    // Remove credentials before loading the SDK so a one-use code is redeemed exactly once.
    window.history.replaceState(window.history.state, '', window.location.pathname)
    async function verify() {
      if (!invite) return setState('failed')
      setState('checking')
      try {
        const { createClient } = await import('@/lib/supabase/client')
        const { error } = await redeemInvite(createClient().auth, invite)
        if (!error) {
          router.replace('/set-password')
          return
        }
      } catch {
        // Do not expose a provider response or the contents of the invitation.
      }
      setState('failed')
    }
    void verify()
  }, [children, router])

  if (state === 'failed') return <InvalidInvite />
  if (state === 'checking') return <p role="status" className="text-muted-foreground">Checking your link…</p>
  return children
}
