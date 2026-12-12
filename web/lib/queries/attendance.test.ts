import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDemoClient } from '@/lib/demo/emulator'
import { createClient } from '@/lib/supabase/server'
import { getWeeklyAttendanceTrend } from './analytics'
import { getStaffDashboard } from './dashboard'
import { fetchExportRows } from './dashboard-export'
import { getStudentsWithResults } from './students'

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))

function fixture(testMode = false) {
  const client = createDemoClient({ now: Date.now, tables: {
    feature_flags: [{ id: 'test_mode', key: 'test_mode', enabled: testMode }],
    students: ['c', 'b', 'd', 'a', 'inactive'].map(id => ({
      id, full_name: id === 'a' || id === 'c' ? 'Duplicate' : id.toUpperCase(), is_active: id !== 'inactive',
    })),
    student_results: ['a', 'inactive'].map(id => ({
      id, student_id: id, subject: 'Math', grade: 'A1',
    })),
    classes: ['one', 'two', 'empty', 'study', 'retired'].map(id => ({
      id, name: id, is_active: id !== 'retired', is_study_space: id === 'study',
    })),
    enrollments: [
      ...['a', 'b', 'c', 'd'].map(id => ({ id, class_id: 'one', student_id: id, is_active: true })),
      { id: 'e', class_id: 'two', student_id: 'a', is_active: true },
      { id: 'f', class_id: 'empty', student_id: 'a', is_active: false },
    ],
    sessions: [
      ...['one', 'two', 'empty', 'study'].map(id => ({ id, class_id: id, session_date: '2026-10-22' })),
      { id: 'monday', class_id: 'one', session_date: '2026-10-19' },
      { id: 'tuesday', class_id: 'one', session_date: '2026-10-20' },
      { id: 'prior', class_id: 'one', session_date: '2026-10-12' },
      { id: 'retired', class_id: 'retired', session_date: '2026-10-12' },
    ],
    attendance_records: [
      ['one', 'a', 'present'], ['one', 'b', 'absent'], ['one', 'c', 'present'],
      ['two', 'a', 'late'], ['study', 'd', 'present'], ['monday', 'a', 'late'],
      ['tuesday', 'a', 'present'], ['prior', 'inactive', 'late'], ['retired', 'a', 'late'],
    ].map(([session_id, student_id, status], id) => ({ id: String(id), session_id, student_id, status })),
  } })
  vi.mocked(createClient).mockResolvedValue(client as unknown as Awaited<ReturnType<typeof createClient>>)
  return client
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-21T16:01:00Z'))
})

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('attendance count projections', () => {
  it('counts unique roster students separately from per-class marks and keeps empty sessions', async () => {
    const client = fixture()
    const rpc = vi.spyOn(client, 'rpc')
    const from = vi.spyOn(client, 'from')
    const { counts, sessions, showNotes } = await getStaffDashboard()
    expect(rpc.mock.calls).toEqual([['get_staff_dashboard', { p_date: '2026-10-22' }]])
    expect(from).not.toHaveBeenCalled()
    expect(showNotes).toBe(false)
    expect(counts).toEqual({
      totalExpected: 4, presentCount: 1, lateCount: 1, absentCount: 1, notHereCount: 1,
    })
    expect(sessions).toHaveLength(3)
    expect(sessions.find(s => s.sessionId === 'one')).toMatchObject({
      totalEnrolled: 4, presentCount: 2, lateCount: 0, absentCount: 1, notHereCount: 1,
    })
    expect(sessions.find(s => s.sessionId === 'empty')).toMatchObject({ totalEnrolled: 0, notHereCount: 0 })
  })

  it('uses Singapore dates, keeps zero days, and includes today exactly once', async () => {
    fixture()
    const normal = (await getStaffDashboard()).history
    expect(normal).toEqual([
      { date: '2026-10-12', present: 0, late: 2 },
      { date: '2026-10-15', present: 0, late: 0 },
      { date: '2026-10-19', present: 0, late: 1 },
      { date: '2026-10-22', present: 2, late: 1 },
    ])
    fixture(true)
    const allDays = (await getStaffDashboard()).history
    expect(allDays).toHaveLength(14)
    expect(allDays[0]).toEqual({ date: '2026-10-09', present: 0, late: 0 })
    expect(allDays.slice(-4)).toEqual([
      normal[2], { date: '2026-10-20', present: 1, late: 0 },
      { date: '2026-10-21', present: 0, late: 0 }, normal[3],
    ])
  })

  it('counts only active students and classes, omits empty weeks, and stops at the exact session count', async () => {
    const client = fixture()
    const rpc = vi.spyOn(client, 'rpc')
    expect(await getWeeklyAttendanceTrend(2)).toEqual([
      { weekStart: '2026-10-19', attendancePct: 80, totalRecords: 5 },
    ])
    expect(rpc).toHaveBeenCalledWith('get_attendance_trends', {
      p_today: '2026-10-22', p_weeks: 2, p_monthly: false,
    })
    fixture(true)
    expect(await getWeeklyAttendanceTrend(2)).toEqual([
      { weekStart: '2026-10-19', attendancePct: 83.3, totalRecords: 6 },
    ])
  })

  it('keeps historical marks for archived students and classes in daily totals and exports', async () => {
    fixture()
    expect((await getStaffDashboard()).history).toContainEqual({ date: '2026-10-12', present: 0, late: 2 })
    const rows = await fetchExportRows(await createClient(), {
      table: 'attendance_records', columns: ['id', 'student_id', 'session_id', 'status'],
    })
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ session_id: 'prior', student_id: 'inactive', status: 'late' }),
      expect.objectContaining({ session_id: 'retired', student_id: 'a', status: 'late' }),
    ]))
    expect(rows.some(row => row.session_id === 'study')).toBe(false)
  })

  it('retains students with no results and pages over a smaller hosted row cap', async () => {
    const client = fixture()
    const makeQuery = client.from
    const from = vi.spyOn(client, 'from').mockImplementation(table => {
      const query = makeQuery(table)
      const limit = query.limit.bind(query)
      vi.spyOn(query, 'limit').mockImplementation(n => limit(Math.min(2, n)))
      return query
    })
    const { students, results } = await getStudentsWithResults()
    // Equal names on separate ID pages keep their original UUID order.
    expect(students.map(row => row.id)).toEqual(['b', 'd', 'a', 'c'])
    expect(results).toEqual([{ studentId: 'a', subject: 'Math', grade: 'A1' }])
    expect(from.mock.calls).toEqual([['students'], ['students']])
  })
})
