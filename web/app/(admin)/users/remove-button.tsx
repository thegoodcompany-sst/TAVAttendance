'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Trash2 } from 'lucide-react'
import { removeUser } from '@/app/actions/invite'
import { useActionFeedback } from '@/components/use-action-feedback'

type Account = { userId: string; name: string }

export function RemoveUserButton({ userId, name }: Account) {
  const [confirming, setConfirming] = useState(false)

  return (
    <>
      <button
        type="button"
        onClick={() => setConfirming(true)}
        aria-haspopup="dialog"
        className="btn btn-ghost text-muted-foreground hover:bg-destructive/5 hover:text-destructive"
        aria-label={`Remove ${name}`}
      >
        <Trash2 size={16} aria-hidden="true" />
        Remove
      </button>
      {confirming && (
        <RemovalDialog userId={userId} name={name} onClose={() => setConfirming(false)} />
      )}
    </>
  )
}

function showDialog(dialog: HTMLDialogElement | null) {
  dialog?.showModal()
}

function RemovalDialog({ userId, name, onClose }: Account & { onClose: () => void }) {
  const router = useRouter()
  const { pending, error, run } = useActionFeedback(
    'Could not confirm removal. Reload the accounts list before trying again.',
  )

  function handleRemove() {
    run(async () => {
      const result = await removeUser(userId)
      if (!result.error) router.refresh()
      return result
    })
  }

  return (
    <dialog
      ref={showDialog}
      aria-labelledby={`remove-${userId}`}
      onCancel={e => { if (pending) e.preventDefault() }}
      onClose={onClose}
      className="panel panel-body m-auto w-[calc(100%-2rem)] max-w-md space-y-4 text-sm backdrop:bg-brand-ink/40"
    >
      <h3 className="section-title" id={`remove-${userId}`}>Remove {name}?</h3>
      <p>This permanently deletes their account and removes their access to TAVA.</p>
      {error && <p className="notice notice-error" role="alert">{error}</p>}
      <form method="dialog" className="flex flex-wrap justify-end gap-2">
        <button type="submit" className="btn btn-secondary" disabled={pending}>Cancel</button>
        <button type="button" onClick={handleRemove} className="btn btn-danger" disabled={pending}>
          {pending ? 'Removing…' : 'Remove account'}
        </button>
      </form>
    </dialog>
  )
}
