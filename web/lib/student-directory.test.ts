import { describe, expect, it } from 'vitest'
import { directoryEntries, matchingStudents } from './student-directory'

const student = { id: 'a', fullName: 'Student A', school: 'North School', yearOfStudy: 'Sec 1' }
const ungraded = { id: 'b', fullName: 'Student B', school: null, yearOfStudy: null }

describe('student directory', () => {
  it('limits each entry to visible directory fields and that student’s own grades', () => {
    const privateRecord = { ...student, notes: 'private', dateOfBirth: 'private' }
    const entries = directoryEntries([ungraded, privateRecord], [
      { studentId: 'a', subject: 'Math', grade: 'B' },
      { studentId: 'a', subject: 'English', grade: 'A' },
      { studentId: 'other', subject: 'Math', grade: 'C' },
    ])
    expect(entries).toEqual([ungraded, { ...student, grades: { Math: 'B', English: 'A' } }])
  })

  it('matches words across name and school even beyond the first batch of results', () => {
    const entries = [...Array(60).fill(ungraded), student]
    expect(matchingStudents(entries, '  NoRth   student ', 'Sec 1')).toEqual([student])
    expect(matchingStudents(entries, 'north', 'Sec 2')).toEqual([])
  })

  it('can find entries with no year and clear all filters', () => {
    const entries = [student, ungraded]
    expect(matchingStudents(entries, '', 'Year not set')).toEqual([ungraded])
    expect(matchingStudents(entries, '  ', '')).toEqual(entries)
  })
})
