'use client'

import { useRef, useState, useTransition } from 'react'

type Action = () => Promise<{ error: string | null }>

export function useActionFeedback(unknownOutcome: string) {
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const busy = useRef(false)

  function run(action: Action) {
    // Block repeat events even before React commits the disabled state.
    if (busy.current || pending) return
    busy.current = true
    setError(null)
    startTransition(async () => {
      try {
        const result = await action()
        setError(result.error)
      } catch {
        setError(unknownOutcome)
      } finally {
        busy.current = false
      }
    })
  }

  return { pending, error, run, clearError: () => setError(null) }
}
