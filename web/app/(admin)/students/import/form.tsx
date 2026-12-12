'use client'

import { useMemo, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Upload } from 'lucide-react'
import { bulkImportStudents, type BulkImportResult } from '@/app/actions/students'
import { parseStudentCsv } from '@/lib/csv'
import { NricWarning } from '@/components/nric-warning'

export function ImportForm() {
  const router = useRouter()
  const [text, setText] = useState('')
  const [consent, setConsent] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<BulkImportResult | null>(null)
  const [isPending, startTransition] = useTransition()

  const { parsed, parseError } = useMemo(() => {
    try {
      return { parsed: parseStudentCsv(text), parseError: null }
    } catch (error) {
      return { parsed: [], parseError: error instanceof Error ? error.message : 'Could not read CSV.' }
    }
  }, [text])

  const ready = consent && parsed.length > 0 && !parseError && !result && !isPending

  function handleImport() {
    if (!ready) return
    setError(null)
    startTransition(async () => {
      try {
        const res = await bulkImportStudents(parsed, consent)
        if (res.error) setError(res.error)
        else {
          setResult(res)
          setConsent(false)
          router.refresh()
        }
      } catch {
        setError('We couldn’t confirm the import. Check the student list before importing again.')
      }
    })
  }

  return (
    <div className="panel-body space-y-5">
      <div>
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
          <label className="field-label mb-0" htmlFor="csv">CSV rows</label>
          <span role="status" className="text-sm text-muted-foreground tabular-nums">
            {parsed.length} row{parsed.length === 1 ? '' : 's'} detected
          </span>
        </div>
        <textarea
          id="csv"
          rows={7}
          value={text}
          autoComplete="off"
          spellCheck={false}
          disabled={isPending}
          aria-describedby="nric-warning"
          aria-invalid={!!parseError}
          onChange={e => {
            setText(e.target.value)
            setResult(null)
            setError(null)
          }}
          className="field font-mono"
          placeholder="Full name,2010-04-12,School,Sec 2,"
        />
        <NricWarning />
      </div>

      <label className="flex cursor-pointer items-start gap-3 rounded-xl bg-brand-soft p-4 text-sm text-brand-ink">
        <input
          type="checkbox"
          checked={consent}
          disabled={isPending || !!result}
          onChange={e => setConsent(e.target.checked)}
          className="size-5 shrink-0 accent-brand"
        />
        I confirm that a parent or guardian has consented to data collection for every student in this import.
      </label>

      {(parseError || error) && <p role="alert" className="notice notice-error">{parseError || error}</p>}

      {result && (
        <div role="status" className={`notice space-y-2 wrap-anywhere ${result.skipped.length ? 'notice-warning' : 'notice-success'}`}>
          <p className="font-semibold">Imported {result.created} student{result.created === 1 ? '' : 's'}.</p>
          {result.skipped.length > 0 && (
            <ul className="list-disc pl-5">
              {result.skipped.map(s => (
                <li key={s.row}>Row {s.row} – {s.reason}</li>
              ))}
            </ul>
          )}
          <p>Check the student list before retrying. Import only rows that are still missing.</p>
        </div>
      )}

      <button type="button" onClick={handleImport} className="btn btn-primary w-full" disabled={!ready}>
        <Upload size={17} aria-hidden />
        {isPending ? 'Importing…' : parsed.length ? `Import ${parsed.length} student${parsed.length === 1 ? '' : 's'}` : 'Import students'}
      </button>
    </div>
  )
}
