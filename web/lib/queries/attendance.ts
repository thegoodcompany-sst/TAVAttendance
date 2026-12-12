import { cache } from 'react'
import { createClient } from '@/lib/supabase/server'
import { todayInTz } from '@/lib/date'
import { type AttendanceStatus } from '@/lib/status'
import { collectById, collectRanges } from './pages'
import { embeddedCount } from './analytics-helpers'

export const attendanceDate = cache(() => todayInTz())

export type StudentTodayEntry = {
  studentId: string
  fullName: string
  classNames: string[]
  status: AttendanceStatus
  markedAt: string | null
}

type RosterRow = {
  student_id: string
  full_name: string
  class_names: string[] | null
  status: AttendanceStatus
  marked_at: string | null
}

async function rosterRows<P extends '*' | 'status'>(date: string, projection: P) {
  const supabase = await createClient()
  type Row = P extends 'status' ? Pick<RosterRow, 'status'> : RosterRow
  return collectRanges<Row>('getRosterForDate', async offset => {
    const query = supabase.rpc('get_roster_for_date', { p_date: date }, { count: 'exact' })
    // Ordering is limited to projected columns. Tied statuses are interchangeable for counting.
    const ordered = projection === 'status'
      ? query.select('status').order('status')
      : query.select('*').order('full_name').order('student_id')
    const { data, error, count } = await ordered.range(offset, offset + 999)
    return { data: Array.isArray(data) ? data : null, error, count }
  })
}

async function getRosterForDate(date: string): Promise<StudentTodayEntry[]> {
  const rows = await rosterRows(date, '*')
  return rows.map(r => ({
    studentId: r.student_id,
    fullName: r.full_name,
    classNames: r.class_names ?? [],
    status: r.status ?? null,
    markedAt: r.marked_at ?? null,
  }))
}

export const getTodayRoster = cache((): Promise<StudentTodayEntry[]> => getRosterForDate(attendanceDate()))

/** The same one-row-per-student RPC as Overview, without names, IDs or timestamps. */
export const getTodayRosterCounts = cache(async () => {
  const data = await rosterRows(attendanceDate(), 'status')
  const counts = { totalExpected: 0, presentCount: 0, lateCount: 0, absentCount: 0, notHereCount: 0 }
  for (const row of data) {
    counts.totalExpected++
    if (row.status === 'present') counts.presentCount++
    else if (row.status === 'late') counts.lateCount++
    else if (row.status === 'absent') counts.absentCount++
    else counts.notHereCount++
  }
  return counts
})

export type SessionSummary = {
  sessionId: string
  className: string
  scheduleTime: string
  presentCount: number
  lateCount: number
  absentCount: number
  notHereCount: number
  totalEnrolled: number
  closed: boolean
  notes: string | null
}

export const getTodaySessions = cache(async (): Promise<SessionSummary[]> => {
  const supabase = await createClient()
  const today = attendanceDate()

  type Count = { count: number }[]
  type SessionRow = {
    id: string
    notes: string | null
    ended_at: string | null
    class: { name: string; schedule_time: string | null; enrollments: Count }
    present: Count
    late: Count
    absent: Count
  }

  const rows = await collectById('getTodaySessions', after => {
    const query = supabase.from('sessions')
      .select(`
        id, notes, ended_at,
        class:classes!inner(name, schedule_time, enrollments(count, student:students!inner())),
        present:attendance_records(count),
        late:attendance_records(count),
        absent:attendance_records(count)
      `, { count: 'exact' })
      .eq('session_date', today)
      .eq('class.is_study_space', false)
      .eq('class.enrollments.is_active', true)
      .eq('class.enrollments.student.is_active', true)
      .eq('present.status', 'present')
      .eq('late.status', 'late')
      .eq('absent.status', 'absent')
      .order('id')
      .limit(1000)
    if (after) query.gt('id', after)
    return query.overrideTypes<SessionRow[], { merge: false }>()
  })

  return rows.map(s => {
    const total = embeddedCount(s.class.enrollments)
    const presentCount = embeddedCount(s.present)
    const lateCount = embeddedCount(s.late)
    const absentCount = embeddedCount(s.absent)
    return {
      sessionId: s.id,
      className: s.class.name,
      scheduleTime: s.class.schedule_time ?? '',
      presentCount,
      lateCount,
      absentCount,
      notHereCount: Math.max(0, total - presentCount - lateCount - absentCount),
      totalEnrolled: total,
      closed: s.ended_at != null,
      notes: s.notes ?? null,
    }
  }).sort((a, b) =>
    (a.scheduleTime || '99').localeCompare(b.scheduleTime || '99') ||
    a.className.localeCompare(b.className) || a.sessionId.localeCompare(b.sessionId))
})
