import { cache } from 'react'
import { createClient } from '@/lib/supabase/server'
import { calendarWindow, filterDatesByTuitionDay } from './analytics-helpers'
import { attendanceDate, type SessionSummary } from './attendance'

export type DailyAttendancePoint = {
  date: string
  present: number
  late: number
}

type Counts = Pick<SessionSummary, 'presentCount' | 'lateCount' | 'absentCount' | 'notHereCount'>
type StaffDashboard = {
  counts: Counts & { totalExpected: number }
  sessions: SessionSummary[]
  history: DailyAttendancePoint[]
  showNotes: boolean
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function hasCounts(row: unknown): row is Counts & Record<string, unknown> {
  if (!row || typeof row !== 'object') return false
  const counts = row as Partial<Counts>
  return isCount(counts.presentCount) && isCount(counts.lateCount)
    && isCount(counts.absentCount) && isCount(counts.notHereCount)
}

function isRoster(row: unknown): row is StaffDashboard['counts'] {
  return hasCounts(row) && isCount(row.totalExpected)
    && row.totalExpected === row.presentCount + row.lateCount + row.absentCount + row.notHereCount
}

function isSession(row: unknown, showNotes: boolean): row is SessionSummary {
  return hasCounts(row) && isCount(row.totalEnrolled)
    && typeof row.sessionId === 'string' && !!row.sessionId.trim()
    && typeof row.className === 'string' && typeof row.scheduleTime === 'string'
    && (!row.scheduleTime || /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?$/.test(row.scheduleTime)
      || row.scheduleTime === '24:00:00')
    && typeof row.closed === 'boolean'
    && (row.notes === null || (showNotes && typeof row.notes === 'string'))
    // Recorded marks can outnumber today's active enrolments.
    && row.notHereCount === Math.max(0, row.totalEnrolled - row.presentCount - row.lateCount - row.absentCount)
}

export const getStaffDashboard = cache(async (): Promise<StaffDashboard> => {
  const today = attendanceDate()
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('get_staff_dashboard', { p_date: today })
  if (error !== null) throw new Error(`getStaffDashboard: ${error?.message ?? 'request failed'}`)

  const { counts, sessions, history, showNotes } = data ?? {}
  if (!isRoster(counts) || !Array.isArray(sessions) || !Array.isArray(history) || typeof showNotes !== 'boolean') {
    throw new Error('getStaffDashboard: invalid response')
  }

  const ids = new Set<string>()
  let present = 0
  let late = 0
  let absent = 0
  let enrolled = 0
  for (const row of sessions) {
    if (!isSession(row, showNotes) || ids.has(row.sessionId) || row.totalEnrolled > counts.totalExpected) {
      throw new Error('getStaffDashboard: invalid session')
    }
    ids.add(row.sessionId)
    present += row.presentCount
    late += row.lateCount
    absent += row.absentCount
    enrolled += row.totalEnrolled
  }
  if (counts.totalExpected > enrolled || counts.presentCount > present
    || counts.lateCount > late || counts.absentCount > absent) {
    throw new Error('getStaffDashboard: invalid roster')
  }

  const window = calendarWindow(today, 14)
  const dates = filterDatesByTuitionDay(window, history.length === window.length)
  if (history.length !== dates.length || history.some((day, index) =>
    day?.date !== dates[index] || !isCount(day.present) || !isCount(day.late)
    || (day.date === today && (day.present !== present || day.late !== late)))) {
    throw new Error('getStaffDashboard: invalid history')
  }

  sessions.sort((a, b) =>
    (a.scheduleTime || '99').localeCompare(b.scheduleTime || '99') ||
    a.className.localeCompare(b.className) || a.sessionId.localeCompare(b.sessionId))
  return { counts, sessions, history, showNotes }
})
