import { Check, ExternalLink } from 'lucide-react'
import type { ResultSlipRow } from '@/lib/queries/result-slips'

type Slip = Omit<ResultSlipRow, 'file_path'> & { hasFile: boolean; fileUrl: string | null }

const date = new Intl.DateTimeFormat('en-SG', {
  timeZone: 'Asia/Singapore', day: 'numeric', month: 'short', year: 'numeric',
})

export function ResultSlip({
  slip, studentName, children,
}: {
  slip: Slip
  studentName?: string
  children?: React.ReactNode
}) {
  const exam = slip.exam_name || 'Result slip'
  const details = [
    studentName && exam,
    slip.subject,
    slip.exam_date && date.format(new Date(slip.exam_date)),
  ].filter(Boolean).join(' · ')

  return (
    <li className="panel-body flex flex-wrap items-center justify-between gap-4">
      <div className="min-w-0 flex-1 basis-40 space-y-1 wrap-anywhere sm:basis-60">
        <h3 className="font-bold text-brand-ink">{studentName || exam}</h3>
        {details && <p className="text-sm text-brand-ink">{details}</p>}
        {slip.uploaded_at && (
          <p className="text-sm text-muted-foreground">
            Uploaded <time dateTime={slip.uploaded_at}>{date.format(new Date(slip.uploaded_at))}</time>
          </p>
        )}
        {slip.hasFile && !slip.fileUrl && (
          <p className="text-sm text-muted-foreground">File unavailable. Refresh the page to try again.</p>
        )}
      </div>
      {slip.score != null && (
        <p className="text-lg font-bold wrap-anywhere text-brand-ink tabular-nums">
          <span className="sr-only">Score </span>{slip.score}
          {slip.max_score != null && <span className="text-sm font-medium text-muted-foreground"> / {slip.max_score}</span>}
        </p>
      )}
      <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2 sm:w-auto sm:justify-end sm:gap-3">
        {slip.fileUrl && (
          <a
            href={slip.fileUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-analytics="result-slip-file"
            className="btn btn-secondary"
          >
            View file <ExternalLink size={16} aria-hidden />
            <span className="sr-only"> for {exam}{studentName && ` · ${studentName}`} (opens in a new tab)</span>
          </a>
        )}
        {slip.acknowledged_at ? (
          <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-emerald-800">
            <Check size={16} aria-hidden /> Acknowledged
          </span>
        ) : children ?? (
          <span className="rounded-lg bg-amber-50 px-2.5 py-1.5 text-sm font-semibold text-amber-900">Pending review</span>
        )}
      </div>
    </li>
  )
}
