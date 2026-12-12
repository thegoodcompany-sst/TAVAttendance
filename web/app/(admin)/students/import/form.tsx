'use client'

import { useMemo, useRef, useState, useTransition } from 'react'
import { Upload } from 'lucide-react'
import { bulkImportStudents, type BulkImportResult } from '@/app/actions/students'
import { parseStudentCsv, studentCsvDraft } from '@/lib/csv'
import { NricWarning } from '@/components/nric-warning'
import { Link } from '@/components/link'

function revealResult(panel: HTMLDivElement | null) {
  panel?.focus({ preventScroll: true })
  panel?.scrollIntoView({ block: 'nearest' })
}

export function ImportForm() {
  const csv = useRef<HTMLTextAreaElement>(null)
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
  const corrections = result?.skipped.filter(issue => issue.action === 'correct') ?? []
  const needsReview = result?.skipped.some(issue => issue.action === 'verify')

  function editDraft(value: string) {
    setText(value)
    setError(null)
    setConsent(false)
    if (result) {
      setResult(null)
      csv.current?.focus()
    }
  }

  function handleImport() {
    if (!ready) return
    setError(null)
    startTransition(async () => {
      try {
        const res = await bulkImportStudents(parsed, consent)
        if (res.error) setError(res.error)
        else setResult(res)
      } catch {
        setResult({ created: 0, skipped: [], error: 'We couldn’t confirm the import. Check the student list before importing again.' })
      } finally {
        setConsent(false)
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
          ref={csv}
          rows={7}
          value={text}
          autoComplete="off"
          spellCheck={false}
          disabled={isPending}
          readOnly={!!result}
          aria-describedby="nric-warning"
          aria-invalid={!!parseError}
          onChange={e => editDraft(e.target.value)}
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
        <div
          ref={revealResult}
          role="region"
          aria-labelledby="import-summary"
          tabIndex={-1}
          className={`notice scroll-mb-4 space-y-3 wrap-anywhere ${result.error || result.skipped.length ? 'notice-warning' : 'notice-success'}`}
        >
          <div role="status" className="space-y-2">
            <p id="import-summary" className="font-semibold">{result.error ?? `Imported ${result.created} student${result.created === 1 ? '' : 's'}.`}</p>
            {result.skipped.length > 0 && <p>{result.skipped.length} {result.skipped.length === 1 ? 'row needs' : 'rows need'} attention.</p>}
            {needsReview && <p>Check any unconfirmed rows in the student list before starting another import.</p>}
          </div>
          {result.skipped.length > 0 && (
            <ul className="max-h-56 list-disc space-y-1 overflow-y-auto pl-5" aria-label="Rows to review" tabIndex={0}>
              {result.skipped.map(s => (
                <li key={s.row}>Row {s.row} – {s.reason}</li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap gap-2">
            {corrections.length > 0 && !needsReview && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => editDraft(studentCsvDraft(corrections.map(issue => parsed[issue.row - 1])))}
              >
                Edit {corrections.length} skipped {corrections.length === 1 ? 'row' : 'rows'}
              </button>
            )}
            <Link className="btn btn-secondary" href="/students">View student list</Link>
            <button type="button" className="btn btn-ghost" onClick={() => editDraft('')}>Start another import</button>
          </div>
        </div>
      )}

      {!result && (
        <button type="button" onClick={handleImport} className="btn btn-primary w-full" disabled={!ready}>
          <Upload size={17} aria-hidden />
          {isPending ? 'Importing…' : parsed.length ? `Import ${parsed.length} student${parsed.length === 1 ? '' : 's'}` : 'Import students'}
        </button>
      )}
    </div>
  )
}
