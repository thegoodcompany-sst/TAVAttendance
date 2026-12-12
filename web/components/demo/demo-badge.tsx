'use client'

import { useState, useTransition } from 'react'
import { resetDemoMode } from '@/app/actions/demo'

export function DemoBadge() {
  const [pending, startTransition] = useTransition()
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function reset() {
    startTransition(async () => {
      try {
        const result = await resetDemoMode()
        setError(result.error)
        setConfirming(false)
      } catch {
        setError('The demo couldn’t reset. Try again.')
      }
    })
  }

  return (
    <div className="flex flex-wrap items-center gap-x-2 text-xs font-semibold" data-testid="demo-badge">
      <span title="Sample data only" className="rounded-md bg-amber-100 px-2.5 py-1 text-amber-950">Demo</span>
      {confirming ? (
        <>
          <button type="button" className="min-h-10 rounded-md text-destructive hover:underline" disabled={pending} onClick={reset}>
            {pending ? 'Resetting…' : 'Reset'}
          </button>
          <button type="button" className="min-h-10 rounded-md text-muted-foreground hover:underline" disabled={pending} onClick={() => setConfirming(false)}>
            Cancel
          </button>
        </>
      ) : (
        <button type="button" className="min-h-10 rounded-md text-muted-foreground hover:underline" onClick={() => setConfirming(true)}>
          Reset demo
        </button>
      )}
      {error && <p role="alert" className="w-full text-destructive">{error}</p>}
    </div>
  )
}
