import type { AttendanceSummaryRow } from '@/lib/queries/analytics'
import { attendancePct } from '@/lib/queries/analytics-helpers'

export type StudentStat = {
  studentId: string
  studentName: string
  classCount: number
  totalSessions: number
  attendancePct: number
}

type Totals = { name: string; total: number; attended: number; count: number }

function accumulate(groups: Map<string, Totals>, id: string, name: string, total: number, attended: number) {
  const stats = groups.get(id) ?? { name, total: 0, attended: 0, count: 0 }
  stats.total += total
  stats.attended += attended
  stats.count++
  groups.set(id, stats)
}

export function summariseAttendance(rows: AttendanceSummaryRow[]) {
  const byClass = new Map<string, Totals>()
  const byStudent = new Map<string, Totals>()
  let records = 0
  let attended = 0

  for (const row of rows) {
    const here = row.presentCount + row.lateCount
    records += row.totalSessions
    attended += here
    accumulate(byClass, row.classId, row.className, row.totalSessions, here)
    accumulate(byStudent, row.studentId, row.studentName, row.totalSessions, here)
  }

  const classes = Array.from(byClass, ([id, stats]) => ({
    id, name: stats.name, students: stats.count, rate: attendancePct(stats.attended, stats.total),
  })).sort((a, b) => b.rate - a.rate)

  const students: StudentStat[] = Array.from(byStudent, ([studentId, stats]) => ({
    studentId,
    studentName: stats.name,
    classCount: stats.count,
    totalSessions: stats.total,
    attendancePct: attendancePct(stats.attended, stats.total),
  }))

  return { classes, students, records, rate: records ? attendancePct(attended, records) : null }
}
