import type { StudentResult, StudentRow } from '@/lib/queries/students'

type Grades = Partial<Record<StudentResult['subject'], string>>
export type DirectoryEntry = StudentRow & { grades?: Grades }

export function directoryEntries(students: StudentRow[], results: StudentResult[]): DirectoryEntry[] {
  const grades = new Map<string, Grades>()
  for (const { studentId, subject, grade } of results) {
    grades.set(studentId, { ...grades.get(studentId), [subject]: grade })
  }

  return students.map(({ id, fullName, school, yearOfStudy }) => ({
    id, fullName, school, yearOfStudy, grades: grades.get(id),
  }))
}

export function yearLabel(student: DirectoryEntry) {
  return student.yearOfStudy || 'Year not set'
}

export function matchingStudents(students: DirectoryEntry[], search: string, year: string) {
  const query = search.toLowerCase().trim()
  if (!query && !year) return students

  const terms = query.split(/\s+/)
  return students.filter(student => {
    if (year && yearLabel(student) !== year) return false
    if (!query) return true
    const text = [student.fullName, student.school, student.yearOfStudy].join(' ').toLowerCase()
    return terms.every(term => text.includes(term))
  })
}
