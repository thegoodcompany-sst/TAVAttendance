import { statusColor, statusLabel, type AttendanceStatus } from '@/lib/status'

export function StatusBadge({ status, absenceInformed = null }: {
  status: AttendanceStatus
  absenceInformed?: boolean | null
}) {
  return (
    <span className={`inline-flex max-w-full items-center rounded-full border px-2.5 py-1 text-xs leading-tight font-semibold ${statusColor(status)}`}>
      {statusLabel(status, absenceInformed)}
    </span>
  )
}
