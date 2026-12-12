'use client'

import { useActionFeedback } from '@/components/use-action-feedback'
import { useRouter } from 'next/navigation'
import { DeactivateButton } from './deactivate-button'
import { deactivateClass } from '@/app/actions/mobile'

export function DeactivateClassButton({ classId, className }: { classId: string; className: string }) {
  const router = useRouter()
  const { pending: isPending, error, run } = useActionFeedback(
    'We couldn’t confirm the change. Check the class list before trying again.',
  )

  function deactivate() {
    run(async () => {
      const result = await deactivateClass(classId)
      if (result.error) return result
      router.push('/mobile/classes')
      return result
    })
  }

  return (
    <div className="text-center">
      <DeactivateButton kind="class" name={className} disabled={isPending} onConfirm={deactivate} />
      {isPending && <p role="status" className="mt-3">Deactivating class…</p>}
      {error && <p role="alert" className="notice notice-error mt-3">{error}</p>}
    </div>
  )
}
