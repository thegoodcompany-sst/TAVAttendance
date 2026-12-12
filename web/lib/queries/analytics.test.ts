import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDemoClient } from '@/lib/demo/emulator'
import { createClient } from '@/lib/supabase/server'
import {
  getAttendanceAnalytics, getAttendanceSummary, getMonthlyAttendanceDrops, getWeeklyAttendanceTrend,
} from './analytics'

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-21T16:00:00Z'))
})

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

type Mark = [date: string, status: string, student?: string, lesson?: string]

function fixture(marks: Mark[], cap = 1000, testMode = false, renameAfterFirstPage = false) {
  const classes = ['english', 'math', 'study', 'closed'].map(id => ({
    id, name: 'Class', is_study_space: id === 'study', is_active: id !== 'closed',
  }))
  const client = createDemoClient({ now: Date.now, tables: {
    feature_flags: [{ id: 'test_mode', key: 'test_mode', enabled: testMode }],
    students: ['a', 'b', 'retired'].map(id => ({ id, full_name: 'Same name', is_active: id !== 'retired' })),
    classes,
    sessions: marks.map(([session_date, , , class_id = 'math'], i) => ({ id: String(i), session_date, class_id })),
    attendance_records: marks.map(([, status, student_id = 'a'], i) => ({
      id: String(i), student_id, session_id: String(i), status,
    })),
  } })
  const makeQuery = client.from
  const from = vi.spyOn(client, 'from').mockImplementation(table => {
    const query = makeQuery(table)
    const limit = query.limit.bind(query)
    const range = query.range.bind(query)
    vi.spyOn(query, 'limit').mockImplementation(n => limit(Math.min(n, cap)))
    vi.spyOn(query, 'range').mockImplementation((start, end) => {
      if (renameAfterFirstPage && start > 0) classes[0].name = 'Writing'
      return range(start, Math.min(end, start + cap - 1))
    })
    return query
  })
  vi.mocked(createClient).mockResolvedValue(client as unknown as Awaited<ReturnType<typeof createClient>>)
  return from
}

describe('attendance analytics', () => {
  it.each([false, true])('compares active students across tuition months and weeks (test mode %s)', async testMode => {
    const from = fixture([
      ['2026-08-03', 'absent'], ['2026-09-07', 'present'],
      ['2026-10-05', 'late'], ['2026-10-08', 'absent'], ['2026-10-10', 'present'],
      ['2026-10-05', 'absent', 'a', 'study'], ['2026-10-08', 'present', 'a', 'closed'],
      ['2026-09-07', 'present', 'retired'], ['2026-10-05', 'absent', 'retired'],
      ['2026-10-26', 'absent'], ['2026-07-30', 'present'],
    ], 2, testMode)
    const result = await getAttendanceAnalytics()
    expect(result.drops).toEqual([{
      studentId: 'a', studentName: 'Same name',
      thisMonthPct: testMode ? 66.7 : 50, lastMonthPct: 100, delta: testMode ? -33.3 : -50,
      thisMonthSessions: testMode ? 3 : 2, lastMonthSessions: 1,
    }])
    expect(result.weeklyTrend).toEqual([
      { weekStart: '2026-08-03', attendancePct: 0, totalRecords: 1 },
      { weekStart: '2026-09-07', attendancePct: 100, totalRecords: 1 },
      { weekStart: '2026-10-05', attendancePct: testMode ? 66.7 : 50, totalRecords: testMode ? 3 : 2 },
    ])
    expect(createClient).toHaveBeenCalledTimes(1)
    expect(from).not.toHaveBeenCalled()
  })

  it('retains December when only a single January week is requested', async () => {
    vi.setSystemTime(new Date('2027-01-07T03:00:00Z'))
    fixture([['2026-12-07', 'present'], ['2027-01-04', 'absent'], ['2027-01-07', 'late', 'b']], 1)
    const result = await getAttendanceAnalytics(1)
    expect(result.drops).toEqual([expect.objectContaining({ studentId: 'a', delta: -100 })])
    expect(result.weeklyTrend).toEqual([{ weekStart: '2027-01-04', attendancePct: 50, totalRecords: 2 }])
  })

  it('keeps leap day and waits for the first eligible March session', async () => {
    vi.setSystemTime(new Date('2024-03-01T10:00:00Z'))
    const leapDay: Mark[] = [['2024-02-29', 'late'], ['2024-03-01', 'present'], ['2024-03-04', 'absent']]
    fixture(leapDay)
    expect(await getMonthlyAttendanceDrops()).toEqual([])
    fixture(leapDay, 1000, true)
    expect(await getMonthlyAttendanceDrops()).toEqual([expect.objectContaining({ delta: 0, thisMonthSessions: 1 })])
    fixture(leapDay)
    vi.setSystemTime(new Date('2024-03-04T10:00:00Z'))
    expect(await getMonthlyAttendanceDrops()).toEqual([expect.objectContaining({ delta: -100 })])
  })

  it.each([false, true])('keeps tied summary rows across pages (rename during read %s)', async rename => {
    const from = fixture([
      ['2026-10-08', 'absent', 'b'], ['2026-10-05', 'present', 'a', 'english'],
      ['2026-10-05', 'late'], ['2026-10-01', 'present', 'a', 'study'],
    ], 1, false, rename)
    expect((await getAttendanceSummary()).map(r => [r.classId, r.studentId, r.attendancePct])).toEqual([
      ['english', 'a', 100], ['math', 'a', 100], ['math', 'b', 0],
    ])
    expect(from).toHaveBeenCalledTimes(3)
  })

  it('does not reuse marks across requests and treats an empty dataset as empty', async () => {
    fixture([['2026-10-05', 'present']])
    expect(await getWeeklyAttendanceTrend()).toHaveLength(1)
    fixture([])
    expect(await getAttendanceAnalytics()).toEqual({ drops: [], weeklyTrend: [] })
    expect(createClient).toHaveBeenCalledTimes(2)
  })
})

function trendResponse(data: unknown, status = 200) {
  const fetch = vi.fn(async () => Response.json(data, { status }))
  const client = createSupabaseClient('https://fixture.invalid', 'fixture', {
    accessToken: async () => 'fixture',
    global: { fetch },
  })
  vi.mocked(createClient).mockResolvedValue(client)
  return fetch
}

const month = {
  student_id: 'a', student_name: 'Student',
  current_attended: 1, current_total: 2, previous_attended: 2, previous_total: 2,
}
const week = { week_start: '2026-10-05', total: 1500, attended: 1000 }

it('loads 1,500 student comparisons and weekly totals in one scalar response', async () => {
  const monthly = Array.from({ length: 1500 }, (_, i) => ({ ...month, student_id: String(i) }))
  const fetch = trendResponse({ monthly, weekly: [week] })
  const { drops, weeklyTrend } = await getAttendanceAnalytics()
  expect(new Set(drops.map(d => d.studentId)).size).toBe(1500)
  expect(drops.every(d => d.delta === -50)).toBe(true)
  expect(weeklyTrend).toEqual([{ weekStart: '2026-10-05', attendancePct: 66.7, totalRecords: 1500 }])
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(fetch).toHaveBeenCalledWith(
    'https://fixture.invalid/rest/v1/rpc/get_attendance_trends',
    expect.objectContaining({ method: 'POST', body: JSON.stringify({ p_today: '2026-10-22', p_weeks: 12, p_monthly: true }) }),
  )
})

it('rejects a failed aggregate request', async () => {
  trendResponse({ message: 'report unavailable' }, 403)
  await expect(getAttendanceAnalytics()).rejects.toThrow('report unavailable')
})

it.each([
  null,
  { monthly: [] },
  { monthly: [month, month], weekly: [] },
  { monthly: [{ ...month, current_attended: 3 }], weekly: [] },
  { monthly: [], weekly: [week, week] },
  { monthly: [], weekly: [{ ...week, week_start: '2026-10-06' }] },
  { monthly: [], weekly: [{ ...week, attended: -1 }] },
])('rejects incomplete or inconsistent totals %#', async data => {
  trendResponse(data)
  await expect(getAttendanceAnalytics()).rejects.toThrow()
})
