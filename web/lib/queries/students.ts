import { cache } from 'react'
import { createClient } from '@/lib/supabase/server'
import { collectById, pagesById } from './pages'
import {
  summarizeByClass,
  yearWindowStart,
  type YearHistoryRecord,
} from '@/lib/student-year-summary'

export type StudentRow = {
  id: string
  fullName: string
  school: string | null
  yearOfStudy: string | null
}

type StudentRecord = {
  id: string
  full_name: string
  school: string | null
  year_of_study: string | null
  student_results?: Omit<StudentResult, 'studentId'>[]
}

async function activeStudents(withResults: boolean) {
  const supabase = await createClient()
  const students: StudentRow[] = []
  const results: StudentResult[] = []
  // A left embed keeps ungraded students. Each visible student has at most
  // two subjects (023), so grades no longer share a centre-wide row cap.
  const pages = pagesById<StudentRecord>('getAllStudents', after => {
    const table = supabase.from('students')
    const selected = withResults
      ? table.select('id, full_name, school, year_of_study, student_results(subject, grade)', { count: 'exact' })
      : table.select('id, full_name, school, year_of_study', { count: 'exact' })
    let query = selected
      .eq('is_active', true)
      .order('id')
      .limit(1000)
    if (after) query = query.gt('id', after)
    return query.returns<StudentRecord[]>()
  })

  for await (const rows of pages) {
    for (const row of rows) {
      students.push({ id: row.id, fullName: row.full_name, school: row.school, yearOfStudy: row.year_of_study })
      for (const { subject, grade } of row.student_results ?? []) {
        results.push({ studentId: row.id, subject, grade })
      }
    }
  }

  // A stable sort preserves cursor order for equal names across pages.
  students.sort((a, b) => a.fullName.localeCompare(b.fullName))
  return { students, results }
}

export const getAllStudents = cache(async () => (await activeStudents(false)).students)
export const getStudentsWithResults = cache(() => activeStudents(true))

type HistoryRow = {
  id: string
  status: YearHistoryRecord['status']
  absence_informed: boolean | null
  marked_at: string
  session: { session_date: string; class: { id: string; name: string } }
}

export async function getStudentYearHistory(studentId: string): Promise<YearHistoryRecord[]> {
  const supabase = await createClient()
  const since = yearWindowStart()
  const rows = await collectById<HistoryRow>('getStudentYearHistory', after => {
    let query = supabase
      .from('attendance_records')
      .select('id, status, marked_at, absence_informed, session:sessions!inner(session_date, class:classes!inner(id, name))', { count: 'exact' })
      .eq('student_id', studentId)
      .eq('session.class.is_study_space', false)
      .gte('session.session_date', since)
      .order('id')
      .limit(1000)
    if (after) query = query.gt('id', after)
    return query.returns<HistoryRow[]>()
  })

  return rows
    .sort((a, b) => Date.parse(b.marked_at) - Date.parse(a.marked_at))
    .map(row => ({
      id: row.id,
      status: row.status,
      absenceInformed: row.absence_informed ?? null,
      markedAt: row.marked_at,
      sessionDate: row.session.session_date,
      classId: row.session.class.id,
      className: row.session.class.name,
    }))
}

export { summarizeByClass as classSummaryFromHistory }

export type StudentResult = {
  studentId: string
  subject: 'Math' | 'English'
  grade: string
}

export async function getStudentResults(studentId: string): Promise<StudentResult[]> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('student_results')
    .select('subject, grade')
    .eq('student_id', studentId)
    .returns<Omit<StudentResult, 'studentId'>[]>()

  if (error) throw new Error(`getStudentResults: ${error.message}`)
  return (data ?? []).map(({ subject, grade }) => ({ studentId, subject, grade }))
}

export async function getStudent(id: string) {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('students')
    .select('id, full_name, school, year_of_study, notes')
    .eq('id', id)
    .maybeSingle()

  if (error) {
    throw new Error(`getStudent: ${error.message}`)
  }
  return data
}
