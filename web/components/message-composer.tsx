'use client'

import { useState, useTransition } from 'react'
import { Send } from 'lucide-react'

function sendError(error: string) {
  if (error.includes('NRIC/FIN')) return 'Remove NRIC or FIN numbers from the subject and message before sending.'
  if (error === 'parent message limit reached') return 'You’ve reached the hourly message limit. Try again later.'
  if (error === 'That parent is not linked to this student.') return error
  if (error === 'Not authenticated.') return 'Sign in again to send messages.'
  return 'We couldn’t send your message. Check your connection and try again.'
}

export function MessageComposer({
  studentId,
  recipientId,
  action,
}: {
  studentId: string
  recipientId?: string
  action: (studentId: string, subject: string, body: string, recipientId?: string) => Promise<{ error: string | null }>
}) {
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()

  function handleSend(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (isPending || !body.trim()) return
    setError(null)
    startTransition(async () => {
      try {
        const result = await action(studentId, subject, body, recipientId)
        if (result.error) {
          setError(sendError(result.error))
          return
        }
        setSubject('')
        setBody('')
      } catch {
        setError('We couldn’t confirm delivery. Check the conversation before sending again.')
      }
    })
  }

  return (
    <form className="space-y-3" onSubmit={handleSend} autoComplete="off" aria-busy={isPending}>
      <div>
        <label className="field-label" htmlFor="message-subject">
          Subject <span className="font-normal text-muted-foreground">(optional)</span>
        </label>
        <input
          id="message-subject"
          value={subject}
          disabled={isPending}
          onChange={event => setSubject(event.target.value)}
          maxLength={200}
          className="field"
          aria-describedby="message-privacy"
        />
      </div>
      <div>
        <label className="field-label" htmlFor="message-body">Message</label>
        <textarea
          id="message-body"
          value={body}
          disabled={isPending}
          onChange={event => setBody(event.target.value)}
          rows={3}
          maxLength={10000}
          required
          className="field block resize-y"
          aria-describedby="message-privacy"
        />
      </div>
      {error && <p role="alert" className="notice notice-error">{error}</p>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p id="message-privacy" className="text-sm text-muted-foreground">Leave out NRIC and FIN numbers.</p>
        <button
          type="submit"
          disabled={isPending || !body.trim()}
          className="btn btn-primary w-full sm:w-auto"
        >
          <Send size={16} aria-hidden /> {isPending ? 'Sending…' : 'Send message'}
        </button>
      </div>
    </form>
  )
}
