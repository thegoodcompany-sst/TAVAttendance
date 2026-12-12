'use client'

import { useEffect, useRef, useState, useTransition } from 'react'
import { NotebookPen } from 'lucide-react'
import { updateSessionNote } from '@/app/actions/sessions'

export function SessionNote({ sessionId, classTitle, note }: {
  sessionId: string
  classTitle: string
  note: string | null
}) {
  const [draft, setDraft] = useState<{ original: string | null; text: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()
  const trigger = useRef<HTMLButtonElement>(null)
  const wasEditing = useRef(false)
  const editing = draft !== null

  useEffect(() => {
    if (wasEditing.current && !editing) trigger.current?.focus()
    wasEditing.current = editing
  }, [editing])

  if (!draft) {
    const existing = Boolean(note?.trim())
    const action = `${existing ? 'Edit' : 'Add'} note for ${classTitle}`
    return (
      <button
        type="button"
        ref={trigger}
        title={action}
        onClick={() => { setError(null); setDraft({ original: note, text: note ?? '' }) }}
        className={existing
          ? 'col-span-full mx-4 mb-4 flex min-h-11 items-start gap-2 rounded-lg bg-slate-50 p-3 text-left text-sm hover:bg-brand-soft sm:mx-5'
          : 'mr-2 inline-flex size-11 items-center justify-center rounded-lg text-muted-foreground hover:bg-brand-soft hover:text-brand sm:mr-3'}
      >
        <NotebookPen size={18} className="shrink-0" aria-hidden="true" />
        <span className="sr-only">{action}</span>
        {existing && <span className="min-w-0 wrap-anywhere whitespace-pre-wrap">{note}</span>}
      </button>
    )
  }

  const changed = note !== draft.original
  return (
    <form
      className="col-span-full space-y-3 px-4 pb-4 sm:px-5"
      onSubmit={event => {
        event.preventDefault()
        if (pending || changed) return
        setError(null)
        start(async () => {
          try {
            const result = await updateSessionNote(sessionId, draft.text)
            if (!result.error) setDraft(null)
            else setError(result.error)
          } catch {
            setError('Check your connection and try again.')
          }
        })
      }}
    >
      <label className="block">
        <span className="field-label">Session note <span className="sr-only">for {classTitle}</span></span>
        <textarea
          autoFocus
          className="field"
          rows={3}
          value={draft.text}
          disabled={pending}
          onChange={event => setDraft({ ...draft, text: event.target.value })}
        />
      </label>
      {changed && <p className="notice notice-warning" role="alert">This note changed while you were editing. Copy your draft, then cancel to see the latest note.</p>}
      {error && <p className="notice notice-error" role="alert">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button className="btn btn-primary" disabled={pending || changed}>{pending ? 'Saving…' : 'Save note'}</button>
        <button type="button" className="btn btn-secondary" disabled={pending} onClick={() => setDraft(null)}>Cancel</button>
      </div>
    </form>
  )
}
