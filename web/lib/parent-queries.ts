import { cache } from 'react'
import { isFeatureEnabled } from '@/lib/feature-flags'
import { withResultSlipFiles, type ResultSlipRow } from '@/lib/queries/result-slips'
import { createAdminClient } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'

export type ParentChild = {
  id: string
  fullName: string
  school: string | null
  yearOfStudy: string | null
}

export const getParentChildren = cache(async (): Promise<ParentChild[]> => {
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('get_parent_children').select('id, full_name, school, year_of_study')
  if (error) throw new Error(`getParentChildren: ${error.message}`)
  if (!Array.isArray(data)) throw new Error('getParentChildren: expected rows')

  return data.map(row => ({
    id: row.id,
    fullName: row.full_name,
    school: row.school,
    yearOfStudy: row.year_of_study,
  }))
})

export async function getParentChild(studentId: string): Promise<ParentChild | null> {
  return (await getParentChildren()).find(child => child.id === studentId) ?? null
}

export async function getParentHome(): Promise<ParentChild[] | null> {
  // get_parent_children enforces both the flag and the family link itself.
  const [portal, children] = await Promise.allSettled([
    isFeatureEnabled('parent_portal'),
    getParentChildren(),
  ])
  if (portal.status === 'rejected') throw portal.reason
  if (!portal.value) return null
  if (children.status === 'rejected') throw children.reason
  return children.value
}

type ParentMessageRow = {
  id: string
  subject: string | null
  body: string
  sent_at: string
  is_from_parent: boolean
}

export async function getParentMessages(studentId: string) {
  const supabase = await createClient()
  const [student, { data, error }] = await Promise.all([
    getParentChild(studentId),
    supabase.rpc('get_parent_messages', { p_student_id: studentId })
      .select('id, subject, body, sent_at, is_from_parent'),
  ])
  if (!student) return null
  if (error) throw new Error(`getParentMessages: ${error.message}`)
  if (!Array.isArray(data)) throw new Error('getParentMessages: expected rows')
  return { student, messageRows: data as ParentMessageRow[] }
}

export async function getParentResultSlips(studentId: string) {
  const supabase = await createClient()
  const [student, { data, error }] = await Promise.all([
    getParentChild(studentId),
    supabase.rpc('get_parent_result_slips', { p_student_id: studentId })
      .select('id, exam_name, exam_date, subject, score, max_score, file_path, uploaded_at, acknowledged_at'),
  ])
  if (!student) return null
  if (error) throw new Error(`getParentResultSlips: ${error.message}`)
  if (!Array.isArray(data)) throw new Error('getParentResultSlips: expected rows')

  // The linked child, never an ID supplied by a slip, determines which folder can be signed.
  const rows = await withResultSlipFiles(data as ResultSlipRow[], {
    studentId: () => student.id,
    client: createAdminClient,
    expiresIn: 5 * 60,
  })
  return { student, rows }
}

export type ParentClassSummary = {
  classId: string
  className: string
  totalSessions: number
  presentCount: number
  lateCount: number
  absentCount: number
  attendancePct: number | null
}

export async function getParentStudentClassSummary(
  studentId: string,
): Promise<ParentClassSummary[]> {
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('get_parent_attendance_summary', {
    p_student_id: studentId,
  })
  if (error) throw new Error(`getParentStudentClassSummary: ${error.message}`)
  if (!Array.isArray(data)) throw new Error('getParentStudentClassSummary: expected rows')

  return data.map((row: {
    class_id: string
    class_name: string
    total_sessions: number
    present_count: number
    late_count: number
    absent_count: number
    attendance_pct: number | null
  }) => ({
    classId: row.class_id,
    className: row.class_name,
    totalSessions: row.total_sessions,
    presentCount: row.present_count,
    lateCount: row.late_count,
    absentCount: row.absent_count,
    attendancePct: row.attendance_pct,
  }))
}
