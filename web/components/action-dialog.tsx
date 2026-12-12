'use client'

import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'

export function ActionDialog({ title, children, onClose }: {
  title: string
  children: ReactNode
  onClose: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={onClose}
      onClick={event => { if (event.target === event.currentTarget) onClose() }}
      className="fixed inset-0 mx-auto mt-auto mb-3 max-h-[90dvh] w-[calc(100%-1.5rem)] max-w-md overflow-y-auto rounded-2xl bg-white text-brand-ink shadow-card-lg backdrop:bg-brand-ink/45 sm:my-auto"
    >
      <div className="p-4 sm:p-5">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 id={titleId} className="min-w-0 wrap-anywhere font-display text-xl font-bold tracking-tight">{title}</h2>
          <button type="button" className="grid size-11 shrink-0 place-items-center rounded-lg hover:bg-muted" aria-label="Close" onClick={onClose}><X size={19} aria-hidden /></button>
        </div>
        {children}
      </div>
    </dialog>
  )
}
