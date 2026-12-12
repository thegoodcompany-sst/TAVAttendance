import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { summariseAttendance } from './summary'
import { StudentAttendanceTable } from './analytics-client'

const base = {
  studentId: 'a', studentName: 'Example', classId: 'A', className: 'English',
  totalSessions: 3, presentCount: 1, lateCount: 1, absentCount: 1, attendancePct: 66.7,
}

describe('attendance summary', () => {
  it('weights rates by records and groups distinct students by ID even with the same name', () => {
    const result = summariseAttendance([
      base,
      { ...base, studentId: 'b' },
      { ...base, classId: 'B', className: 'Maths', totalSessions: 1, presentCount: 0, absentCount: 0, attendancePct: 100 },
    ])
    expect(result.records).toBe(7)
    expect(result.rate).toBe(71.4)
    expect(result.classes).toEqual([
      { id: 'B', name: 'Maths', rate: 100, students: 1 },
      { id: 'A', name: 'English', rate: 66.7, students: 2 },
    ])
    expect(result.students).toEqual([
      { studentId: 'a', studentName: 'Example', classCount: 2, totalSessions: 4, attendancePct: 75 },
      { studentId: 'b', studentName: 'Example', classCount: 1, totalSessions: 3, attendancePct: 66.7 },
    ])
  })

  it('distinguishes no attendance records from all absences', () => {
    expect(summariseAttendance([]).rate).toBeNull()
    const absent = { ...base, lateCount: 0, presentCount: 0, absentCount: 3, attendancePct: 0 }
    expect(summariseAttendance([absent]).rate).toBe(0)
  })

  it('renders highest attendance first with all four bands and accessible sorting', () => {
    const students = [74.9, 75, 85, 95].map(attendancePct => ({
      studentId: String(attendancePct), studentName: 'Example', attendancePct, classCount: 1, totalSessions: 10,
    }))
    const html = renderToStaticMarkup(<StudentAttendanceTable students={students} />)
    expect(html).toMatch(/Excellent.*Good.*Watch.*At risk/)
    expect(html).toContain('aria-sort="descending"')
    expect(html).toContain('aria-label="Sort students by"')
  })
})
