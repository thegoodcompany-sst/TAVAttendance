'use client'

import { useActionFeedback } from '@/components/use-action-feedback'
import { useRouter } from 'next/navigation'
import { Play } from 'lucide-react'
import { startTodayClass } from '@/app/actions/mobile'

export function StartClassButton({ classId }: { classId: string }) {
  const router = useRouter()
  const { pending: isPending, error, run } = useActionFeedback(
    'We couldn’t confirm the start. Check the class register before trying again.',
  )

  function startClass() {
    run(async () => {
      const result = await startTodayClass(classId)
      if (result.error) return result
      if (result.sessionId) router.push(`/mobile/sessions/${result.sessionId}`)
      else router.refresh()
      return result
    })
  }

  return (
    <div>
      <button type="button" onClick={startClass} disabled={isPending} className="btn btn-primary min-h-12 w-full">
        <Play size={16} fill="currentColor" aria-hidden="true" />
        {isPending ? 'Starting…' : 'Start today’s class'}
      </button>
      {error && <p role="alert" className="notice notice-error mt-3">{error}</p>}
    </div>
  )
}
