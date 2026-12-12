'use client'

import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import { wipeOperationalData } from '@/app/actions/wipe'
import { useActionFeedback } from '@/components/use-action-feedback'

const PHRASE = 'WIPE ALL DATA'

export function WipeForm() {
  const [value, setValue] = useState('')
  const [counts, setCounts] = useState<Record<string, number> | null>(null)
  const { pending, error, run } = useActionFeedback(
    'The wipe may have started. Check the records and private files before taking any further action.',
  )

  function submit() {
    if (value !== PHRASE || counts) return
    run(async () => {
      setValue('')
      const result = await wipeOperationalData(value)
      // Storage cleanup can fail after the records have already been deleted.
      setCounts(result.counts)
      return result
    })
  }

  return (
    <div className="panel-body space-y-4 text-sm [overflow-wrap:anywhere]">
      {!counts && (
        <>
          <label htmlFor="confirmation" className="block leading-relaxed">
            Type <code className="rounded bg-muted px-1.5 py-1 font-bold">{PHRASE}</code> to enable the wipe.
          </label>
          <div className="flex flex-wrap items-center gap-3">
            <input
              id="confirmation"
              type="text"
              value={value}
              onChange={e => setValue(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              disabled={pending}
              className="field max-w-sm font-mono"
              aria-label="Confirmation phrase"
            />
            <button
              type="button"
              className="btn btn-danger"
              disabled={value !== PHRASE || pending}
              onClick={submit}
            >
              <Trash2 size={17} aria-hidden="true" />
              {pending ? 'Wiping…' : 'Wipe all data'}
            </button>
          </div>
        </>
      )}
      {error && <p className="notice notice-error" role="alert">{error}</p>}
      {counts && (
        <div role="status">
          <h3 className="font-bold">{error ? 'Records deleted before cleanup failed' : 'Wipe complete'}</h3>
          <dl className="mt-2 divide-y divide-border">
            {Object.entries(counts).map(([table, n]) => (
              <div key={table} className="flex justify-between gap-4 py-2">
                <dt className="first-letter:uppercase">{table.replaceAll('_', ' ')}</dt>
                <dd className="font-semibold tabular-nums">{n} deleted</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </div>
  )
}
