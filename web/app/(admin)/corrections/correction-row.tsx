'use client'

import { useState } from 'react'
import { Check } from 'lucide-react'
import { applyCorrection, rejectCorrection } from '@/app/actions/corrections'
import type { PendingCorrection } from '@/lib/queries/pdpa'
import { useActionFeedback } from '@/components/use-action-feedback'

const submitted = new Intl.DateTimeFormat('en-SG', {
  timeZone: 'Asia/Singapore', day: 'numeric', month: 'short', year: 'numeric',
})

export function CorrectionRow({ request }: { request: Omit<PendingCorrection, 'studentId'> }) {
  const [rejecting, setRejecting] = useState(false)
  const [reviewNote, setReviewNote] = useState('')
  const { pending, error, run, clearError } = useActionFeedback(
    'Could not confirm your decision. Reload the requests before trying again.',
  )

  const field = request.fieldName.replaceAll('_', ' ').replace(/^./, c => c.toUpperCase())
  const subject = `${field} change for ${request.studentName}`

  return (
    <article className="panel text-sm [overflow-wrap:anywhere]">
      <header className="panel-head">
        <h3 className="font-bold text-brand-ink">{request.studentName} · {field}</h3>
        <span className="text-muted-foreground">
          Submitted <time dateTime={request.createdAt}>{submitted.format(new Date(request.createdAt))}</time>
        </span>
      </header>
      <div className="panel-body space-y-4">
        <dl className="grid sm:grid-cols-2">
          <div className="rounded-t-xl bg-muted p-3 sm:rounded-l-xl sm:rounded-tr-none">
            <dt className="text-muted-foreground">At submission</dt>
            <dd className="mt-1 whitespace-pre-wrap font-medium">{request.currentValue || 'No value'}</dd>
          </div>
          <div className="rounded-b-xl bg-brand-soft p-3 sm:rounded-r-xl sm:rounded-bl-none">
            <dt className="text-brand">Requested</dt>
            <dd className="mt-1 whitespace-pre-wrap font-bold">{request.requestedValue || 'No value'}</dd>
          </div>
        </dl>
        {error && <p className="notice notice-error" role="alert">{error}</p>}
        {rejecting ? (
          <>
            <div>
              <label className="field-label" htmlFor={`reason-${request.id}`}>Reason for rejection (optional)</label>
              <input
                id={`reason-${request.id}`}
                autoFocus
                disabled={pending}
                autoComplete="off"
                value={reviewNote}
                onChange={e => setReviewNote(e.target.value)}
                className="field"
              />
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => { setRejecting(false); setReviewNote(''); clearError() }}
                disabled={pending}
                className="btn btn-secondary"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => run(() => rejectCorrection(request.id, reviewNote))}
                disabled={pending}
                className="btn btn-danger"
                aria-label={`Confirm rejection of ${subject}`}
              >
                {pending ? 'Rejecting…' : 'Confirm rejection'}
              </button>
            </div>
          </>
        ) : (
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => { clearError(); setRejecting(true) }}
              disabled={pending}
              className="btn btn-secondary"
              aria-label={`Reject ${subject}`}
            >
              Reject
            </button>
            <button
              type="button"
              onClick={() => run(() => applyCorrection(request.id))}
              disabled={pending}
              className="btn btn-primary"
              aria-label={`Apply change to ${field} for ${request.studentName}`}
            >
              <Check size={16} aria-hidden="true" /> {pending ? 'Applying…' : 'Apply change'}
            </button>
          </div>
        )}
      </div>
    </article>
  )
}
