'use client'

import { useState, useTransition } from 'react'
import { CreditCard } from 'lucide-react'
import { pairNfcChip, revokeNfcChip } from '@/app/actions/nfc'
import type { StudentNfcBinding } from '@/lib/queries/nfc'

export function NfcPanel({
  studentId,
  studentName,
  binding,
}: {
  studentId: string
  studentName: string
  binding: StudentNfcBinding | null
}) {
  const [uid, setUid] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()

  function updateCard(action: 'pair' | 'revoke') {
    if (isPending) return
    setError(null)
    startTransition(async () => {
      const { error } = action === 'pair'
        ? await pairNfcChip(studentId, uid)
        : await revokeNfcChip(studentId)
      if (error) setError(error)
      else setUid('')
    })
  }

  return (
    <section className="panel text-sm">
      <div className="panel-head">
        <h2 className="section-title">Arrival card</h2>
      </div>
      <div className="panel-body space-y-4">
        <div role="status">
          {binding ? (
            <>
              <p className="font-semibold text-emerald-800">
                Active card ending <span className="font-mono">…{binding.chipUidSuffix}</span>
              </p>
              <p className="text-muted-foreground">
                Issued {new Date(binding.issuedAt).toLocaleDateString('en-SG', { timeZone: 'Asia/Singapore' })}
              </p>
            </>
          ) : (
            <p className="text-muted-foreground">No active card.</p>
          )}
        </div>

        <form
          onSubmit={event => { event.preventDefault(); updateCard('pair') }}
          className="space-y-3"
          aria-busy={isPending}
        >
          <div>
            <label className="field-label" htmlFor="chip-uid">Chip UID</label>
            <p id="chip-hint" className="mb-2 text-muted-foreground">
              Ask {studentName} to tap the new card at the station. Enter the code shown there. Only the last four characters appear here after pairing.
            </p>
            <input
              id="chip-uid"
              aria-describedby="chip-hint"
              value={uid}
              required
              disabled={isPending}
              onChange={e => setUid(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              className="field font-mono"
            />
          </div>
          {error && <p role="alert" className="notice notice-error">{error}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" disabled={isPending || !uid.trim()} className="btn btn-primary">
              <CreditCard size={17} aria-hidden />
              {binding ? 'Reissue card' : 'Pair card'}
            </button>
            {binding && (
              <button
                type="button"
                onClick={() => updateCard('revoke')}
                disabled={isPending}
                className="btn btn-secondary text-rose-800"
              >
                Revoke card
              </button>
            )}
          </div>
          {isPending && <p role="status">Updating card…</p>}
        </form>
      </div>
    </section>
  )
}
