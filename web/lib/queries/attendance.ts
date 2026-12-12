import { cache } from 'react'
import { createClient } from '@/lib/supabase/server'
import { todayInTz } from '@/lib/date'
import { type AttendanceStatus } from '@/lib/status'
import { collectRanges } from './pages'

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

export const getTodayRoster = cache(async (): Promise<StudentTodayEntry[]> => {
  const date = attendanceDate()
  const supabase = await createClient()
  const rows = await collectRanges<RosterRow>('getRosterForDate', offset => supabase
    .rpc('get_roster_for_date', { p_date: date }, { count: 'exact' })
    .select('*')
    .order('full_name')
    .order('student_id')
    .range(offset, offset + 999),
  )
  return rows.map(r => ({
    studentId: r.student_id,
    fullName: r.full_name,
    classNames: r.class_names ?? [],
    status: r.status ?? null,
    markedAt: r.marked_at ?? null,
  }))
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
