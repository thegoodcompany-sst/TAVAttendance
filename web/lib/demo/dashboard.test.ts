import { expect, it } from 'vitest'
import { createDemoClient } from './emulator'
import type { DemoTables } from './seed'

const date = '2026-10-20' // Tuesday

async function dashboard(testMode: boolean, showNotes: boolean) {
  const tables: DemoTables = {
    feature_flags: [
      { id: 'test', key: 'test_mode', enabled: testMode },
      { id: 'notes', key: 'session_notes', enabled: showNotes },
    ],
    classes: [
      { id: 'a', name: 'A', schedule_time: null, is_active: true },
      { id: 'b', name: 'B', schedule_time: '18:00', is_active: true },
      { id: 'old', name: 'Archived', is_active: false },
      { id: 'space', name: 'Study Space', is_study_space: true },
    ],
    sessions: [
      { id: 'a', class_id: 'a', session_date: date, notes: 'A note' },
      { id: 'b', class_id: 'b', session_date: date, notes: 'B note', ended_at: '2026-10-20T11:30:00Z' },
      { id: 'old', class_id: 'old', session_date: '2026-10-19' },
      { id: 'space', class_id: 'space', session_date: date },
    ],
    students: ['both', 'waiting', 'archived', 'study'].map(id => ({ id, is_active: id !== 'archived' })),
    enrollments: [
      { id: '1', class_id: 'a', student_id: 'both', is_active: true },
      { id: '2', class_id: 'b', student_id: 'both', is_active: true },
      { id: '3', class_id: 'b', student_id: 'waiting', is_active: true },
      { id: '4', class_id: 'a', student_id: 'archived', is_active: true },
      { id: '5', class_id: 'space', student_id: 'study', is_active: true },
    ],
    attendance_records: [
      { id: '1', session_id: 'a', student_id: 'both', status: 'present' },
      { id: '2', session_id: 'b', student_id: 'both', status: 'late' },
      { id: '3', session_id: 'a', student_id: 'archived', status: 'absent' },
      { id: '4', session_id: 'old', student_id: 'archived', status: 'present' },
      { id: '5', session_id: 'space', student_id: 'study', status: 'late' },
    ],
  }
  const client = createDemoClient({ tables, now: Date.now })
  const { data, error } = await client.rpc('get_staff_dashboard', { p_date: date })
  expect(error).toBeNull()
  return data
}

it('separates active students from tuition marks and includes all 14 days in test mode', async () => {
  const { counts, sessions, history, showNotes } = await dashboard(true, true)
  expect(counts).toEqual({ totalExpected: 2, lateCount: 1, presentCount: 0, absentCount: 0, notHereCount: 1 })
  expect(showNotes).toBe(true)
  expect(sessions).toEqual([
    { sessionId: 'b', className: 'B', scheduleTime: '18:00', closed: true, notes: 'B note',
      totalEnrolled: 2, presentCount: 0, lateCount: 1, absentCount: 0, notHereCount: 1 },
    { sessionId: 'a', className: 'A', scheduleTime: '', closed: false, notes: 'A note',
      totalEnrolled: 1, presentCount: 1, lateCount: 0, absentCount: 1, notHereCount: 0 },
  ])
  expect(history).toHaveLength(14)
  expect(history[0]).toEqual({ date: '2026-10-07', present: 0, late: 0 })
  expect(history.at(-1)).toEqual({ date, present: 1, late: 1 })
})

it('keeps today’s sessions off schedule, hides disabled notes and charts only tuition days', async () => {
  const { sessions, history, showNotes } = await dashboard(false, false)
  expect(showNotes).toBe(false)
  expect(sessions).toMatchObject([{ notes: null }, { notes: null }])
  expect(history).toEqual([
    { date: '2026-10-08', present: 0, late: 0 },
    { date: '2026-10-12', present: 0, late: 0 },
    { date: '2026-10-15', present: 0, late: 0 },
    { date: '2026-10-19', present: 1, late: 0 },
  ])
})
