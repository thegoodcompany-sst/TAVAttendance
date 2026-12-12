'use client'

import { useState, useTransition } from 'react'
import { Check } from 'lucide-react'
import { acknowledgeSlip } from '@/app/actions/result-slips'

export function AcknowledgeButton({ id, label }: { id: string; label: string }) {
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()

  function handleClick() {
    setError(null)
    startTransition(async () => {
      try {
        const result = await acknowledgeSlip(id)
        if (result.error) setError(result.error)
      } catch {
        setError('We couldn’t confirm the update. Refresh the page to check the slip.')
      }
    })
  }

  return (
    <div className="min-w-0">
      <button type="button" onClick={handleClick} disabled={isPending} className="btn btn-primary">
        <Check size={16} aria-hidden /> {isPending ? 'Saving…' : 'Acknowledge'}
        <span className="sr-only"> {label}</span>
      </button>
      {error && <p role="alert" className="notice notice-error mt-2 max-w-xs">{error}</p>}
    </div>
  )
}
