'use client'

import { useState } from 'react'
import { ActionDialog } from '@/components/action-dialog'

type DeactivateButtonProps = {
  kind: 'student' | 'class'
  name: string
  disabled: boolean
  onConfirm: () => void
}

export function DeactivateButton({ kind, name, disabled, onConfirm }: DeactivateButtonProps) {
  const [confirming, setConfirming] = useState(false)
  const close = () => setConfirming(false)

  return (
    <>
      <button
        type="button"
        className="btn btn-secondary grow text-destructive"
        disabled={disabled}
        onClick={() => setConfirming(true)}
      >
        {kind === 'student' ? 'Deactivate' : 'Deactivate class'}
      </button>
      {confirming && (
        <ActionDialog title={`Deactivate ${kind}?`} onClose={close}>
          <p className="wrap-anywhere text-left text-sm leading-relaxed text-muted-foreground">
            <strong className="text-brand-ink">{name}</strong> will no longer appear on active lists.
            Past attendance records will be kept.
          </p>
          <div className="mt-5 flex flex-wrap gap-3">
            <button type="button" className="btn btn-secondary grow" onClick={close}>Cancel</button>
            <button
              type="button"
              className="btn btn-danger grow"
              disabled={disabled}
              onClick={() => { close(); onConfirm() }}
            >
              Deactivate {kind}
            </button>
          </div>
        </ActionDialog>
      )}
    </>
  )
}
