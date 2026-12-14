import { createClient } from '@/lib/supabase/server'
import { getAttendanceSummary } from '@/lib/queries/analytics'
import { attendancePct } from './analytics-helpers'

export type AwardCandidate = {
  studentId: string
  studentName: string
  totalSessions: number
  attendancePct: number
  lateCount: number
}

// Award periods label the awards. Candidate ranking uses lifetime attendance.
export async function getAwardCandidates(): Promise<AwardCandidate[]> {
  const rows = await getAttendanceSummary()
  const agg = new Map<string, { name: string; total: number; attended: number; late: number }>()
  for (const r of rows) {
    const e = agg.get(r.studentId) ?? { name: r.studentName, total: 0, attended: 0, late: 0 }
    e.total += r.totalSessions
    e.attended += r.presentCount + r.lateCount
    e.late += r.lateCount
    agg.set(r.studentId, e)
  }
  return Array.from(agg.entries())
    .filter(([, v]) => v.total > 0)
    .map(([studentId, v]) => ({
      studentId,
      studentName: v.name,
      totalSessions: v.total,
      attendancePct: attendancePct(v.attended, v.total),
      lateCount: v.late,
    }))
}

export type GivenAward = {
  id: string
  studentId: string
  studentName: string
  awardType: string
  awardedAt: string
}

type AwardRow = {
  id: string
  student_id: string
  award_type: GivenAward['awardType']
  awarded_at: string
  student: { full_name: string } | null
}

export async function getAwardsForPeriod(period: string): Promise<GivenAward[]> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('awards')
    .select<string, AwardRow>('id, student_id, award_type, awarded_at, student:students(full_name)')
    .eq('period', period)
    .order('awarded_at', { ascending: false })

  if (error) {
    throw new Error(`getAwardsForPeriod: ${error.message}`)
  }
  return (data ?? []).map(r => ({
    id: r.id,
    studentId: r.student_id,
    studentName: r.student?.full_name ?? 'Unknown',
    awardType: r.award_type,
    awardedAt: r.awarded_at,
  }))
}
