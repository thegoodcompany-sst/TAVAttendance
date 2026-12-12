export type AttendanceStatus = 'present' | 'late' | 'absent' | null

export const attendanceConflict = 'Attendance changed elsewhere. Check the latest mark before trying again.'
export const dismissalConflict = 'This student has been dismissed. Undo the dismissal at the kiosk before clearing attendance or marking them absent.'

export function statusLabel(
  status: AttendanceStatus,
  absenceInformed: boolean | null = null,
): string {
  if (!status) return 'Not here yet'
  if (status === 'absent') {
    if (absenceInformed === true) return 'Absent (informed)'
    if (absenceInformed === false) return 'Absent (no notice)'
    return 'Absent'
  }
  return { present: 'On time', late: 'Late' }[status] ?? status
}

/** Roster / session-detail wording uses "Present" instead of "On time". */
export function rosterStatusLabel(
  status: AttendanceStatus,
  absenceInformed: boolean | null = null,
): string {
  return status === 'present' ? 'Present' : statusLabel(status, absenceInformed)
}

export function statusColor(status: AttendanceStatus): string {
  switch (status) {
    case 'present': return 'bg-emerald-50 text-emerald-800 border-emerald-200'
    case 'late':    return 'bg-amber-50 text-amber-900 border-amber-200'
    case 'absent':  return 'bg-rose-50 text-rose-800 border-rose-200'
    default:        return 'bg-slate-50 text-slate-700 border-slate-200'
  }
}
