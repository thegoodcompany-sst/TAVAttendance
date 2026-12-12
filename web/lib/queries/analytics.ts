import { cache } from 'react'
import { weekStartOf } from '@/lib/date'
import { isFeatureEnabled } from '@/lib/feature-flags'
import { createClient } from '@/lib/supabase/server'
import {
  calendarWindow,
  embeddedCount,
  filterDatesByTuitionDay,
  monthlyDropsFromBuckets,
  weeklyAttendanceFromRecords,
} from './analytics-helpers'
import { attendanceDate, getTodaySessions } from './attendance'
import { collectById, collectRanges } from './pages'

export type DailyAttendancePoint = {
  date: string
  present: number
  late: number
}

export async function getDailyAttendance(days = 14): Promise<DailyAttendancePoint[]> {
  const today = attendanceDate()
  const dates = calendarWindow(today, days)
  if (!dates.length) return []

  const supabase = await createClient()
  const [history, sessions, testMode] = await Promise.all([
    collectById('getDailyAttendance', after => {
      const query = supabase
        .from('sessions')
        .select(`
          id, session_date, class:classes!inner(),
          present:attendance_records(count), late:attendance_records(count)
        `, { count: 'exact' })
        .eq('class.is_study_space', false)
        .eq('present.status', 'present')
        .eq('late.status', 'late')
        .gte('session_date', dates[0])
        .lt('session_date', today)
        .order('id')
        .limit(1000)
      return after ? query.gt('id', after) : query
    }),
    getTodaySessions(),
    isFeatureEnabled('test_mode'),
  ])

  const points = new Map(filterDatesByTuitionDay(dates, testMode)
    .map(date => [date, { date, present: 0, late: 0 }]))
  for (const row of history) {
    const point = points.get(row.session_date)
    if (!point) continue
    point.present += embeddedCount(row.present)
    point.late += embeddedCount(row.late)
  }
  // Share today's counts with the schedule even during live check-ins.
  const current = points.get(today)
  if (current) {
    for (const session of sessions) {
      current.present += session.presentCount
      current.late += session.lateCount
    }
  }
  return [...points.values()]
}

export type AttendanceSummaryRow = {
  studentId: string
  studentName: string
  classId: string
  className: string
  totalSessions: number
  presentCount: number
  lateCount: number
  absentCount: number
  attendancePct: number | null
}

export const getAttendanceSummary = cache(async (): Promise<AttendanceSummaryRow[]> => {
  const supabase = await createClient()
  const rows = await collectRanges('getAttendanceSummary', offset => supabase
    .from('attendance_summary')
    .select(`
      student_id, student_name, class_id, class_name, total_sessions,
      present_count, late_count, absent_count, attendance_pct
    `, { count: 'exact' })
    .order('class_id')
    .order('student_id')
    .range(offset, offset + 999),
  )
  return rows.map(r => ({
    studentId: r.student_id,
    studentName: r.student_name,
    classId: r.class_id,
    className: r.class_name,
    totalSessions: r.total_sessions,
    presentCount: r.present_count,
    lateCount: r.late_count,
    absentCount: r.absent_count,
    attendancePct: r.attendance_pct,
  }))
})

export type StudentMonthlyDrop = {
  studentId: string
  studentName: string
  thisMonthPct: number
  lastMonthPct: number
  delta: number
  thisMonthSessions: number
  lastMonthSessions: number
}

export type WeeklyAttendancePoint = {
  weekStart: string
  attendancePct: number
  totalRecords: number
}

function counts(total: unknown, attended: unknown) {
  if (typeof total !== 'number' || typeof attended !== 'number' ||
      !Number.isSafeInteger(total) || !Number.isSafeInteger(attended) ||
      total < 1 || attended < 0 || attended > total) {
    throw new Error('Invalid attendance totals')
  }
  return { total, attended }
}

async function getTrends(weeks: number, monthly: boolean) {
  const today = attendanceDate()
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('get_attendance_trends', {
    p_today: today, p_weeks: weeks, p_monthly: monthly,
  })
  if (error !== null) throw new Error(`getAttendanceAnalytics: ${error?.message ?? 'request failed'}`)
  if (!Array.isArray(data?.monthly) || !Array.isArray(data?.weekly)) {
    throw new Error('Invalid attendance report')
  }

  const studentIds = new Set<string>()
  const drops = monthlyDropsFromBuckets(data.monthly.map((row: Record<string, unknown>) => {
    const id = row?.student_id
    if (!monthly || typeof id !== 'string' || !id || studentIds.has(id) || typeof row.student_name !== 'string') {
      throw new Error('Invalid monthly attendance')
    }
    studentIds.add(id)
    return {
      studentId: id,
      studentName: row.student_name,
      thisMonth: counts(row.current_total, row.current_attended),
      lastMonth: counts(row.previous_total, row.previous_attended),
    }
  }))

  let previous = ''
  const weeklyTrend = weeklyAttendanceFromRecords(data.weekly.map((row: Record<string, unknown>) => {
    const date = row?.week_start
    if (typeof date !== 'string' || date <= previous || date > today ||
        weekStartOf(date) !== date || data.weekly.length > weeks) {
      throw new Error('Invalid weekly attendance')
    }
    previous = date
    return { date, ...counts(row.total, row.attended) }
  }))
  return { drops, weeklyTrend }
}

export async function getMonthlyAttendanceDrops(): Promise<StudentMonthlyDrop[]> {
  return (await getTrends(0, true)).drops
}

export async function getWeeklyAttendanceTrend(weeks = 12): Promise<WeeklyAttendancePoint[]> {
  return weeks < 1 ? [] : (await getTrends(weeks, false)).weeklyTrend
}

export function getAttendanceAnalytics(weeks = 12) {
  return getTrends(weeks, true)
}
