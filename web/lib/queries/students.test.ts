import { expect, it, vi } from 'vitest'
import { createDemoClient } from '@/lib/demo/emulator'
import { yearWindowStart } from '@/lib/student-year-summary'
import { classSummaryFromHistory, getAllStudents, getStudentResults, getStudentYearHistory } from './students'

const { createClient } = vi.hoisted(() => ({ createClient: vi.fn() }))
vi.mock('@/lib/supabase/server', () => ({ createClient }))

function fixture(size = 1) {
  const since = yearWindowStart()
  const marks = Array.from({ length: size }, (_, i) => ({
    id: String(i).padStart(4, '0'),
    student_id: 'student',
    session_id: 'lesson',
    marked_at: new Date(Date.parse(since) + i * 1000).toISOString(),
    status: i ? 'present' : 'absent',
    absence_informed: i ? null : false,
  }))
  const client = createDemoClient({
    now: () => 0,
    tables: {
      students: [
        { id: 'student', full_name: 'Archived', is_active: false },
        { id: 'other', full_name: 'Active', is_active: true },
      ],
      student_results: [
        { id: 'math', student_id: 'student', subject: 'Math', grade: 'AL1' },
        { id: 'english', student_id: 'other', subject: 'English', grade: 'AL2' },
      ],
      classes: [
        { id: 'class', name: 'Math', is_study_space: false, is_active: false },
        { id: 'internal', name: 'Study Space', is_study_space: true },
      ],
      sessions: [
        { id: 'lesson', class_id: 'class', session_date: since },
        { id: 'old', class_id: 'class', session_date: '2000-01-01' },
        { id: 'study', class_id: 'internal', session_date: since },
      ],
      attendance_records: [
        ...marks,
        { ...marks[0], id: 'other', student_id: 'other' },
        { ...marks[0], id: 'old', session_id: 'old' },
        { ...marks[0], id: 'study', session_id: 'study' },
      ],
    },
  })
  createClient.mockResolvedValue(client)
  return vi.spyOn(client, 'from')
}

it('includes all pages in class totals and shows the newest marks first', async () => {
  const from = fixture(1001)
  const history = await getStudentYearHistory('student')
  expect(history).toHaveLength(1001)
  expect(history[0].id).toBe('1000')
  expect(history.at(-1)).toMatchObject({ id: '0000', absenceInformed: false })
  expect(classSummaryFromHistory(history)).toMatchObject([
    { className: 'Math', totalSessions: 1001, presentCount: 1000, absentCount: 1 },
  ])
  expect(from).toHaveBeenCalledTimes(2)
})

it('keeps archived history and grades scoped to the student while listing only active students', async () => {
  const from = fixture()
  expect(await getStudentYearHistory('student')).toMatchObject([{ id: '0000', classId: 'class' }])
  expect(await getStudentResults('student')).toEqual([{ studentId: 'student', subject: 'Math', grade: 'AL1' }])
  expect(await getAllStudents()).toMatchObject([{ id: 'other' }])
  expect(from.mock.calls).toEqual([['attendance_records'], ['student_results'], ['students']])
})

it('rejects the whole history if a later page fails', async () => {
  const from = fixture(1001)
  const original = from.getMockImplementation()!
  from.mockImplementationOnce(original).mockImplementationOnce(() => {
    throw new Error('history unavailable')
  })
  await expect(getStudentYearHistory('student')).rejects.toThrow('history unavailable')
})
