import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import { createClient } from '@/lib/supabase/server'
import { getMobileClasses, getMobileEnrollmentData, getMobileSession, getMobileSignInEntries } from './mobile-queries'

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))

// One row per response, with the count of rows still visible after the cursor.
function fixture(tables: Record<string, (Record<string, unknown> | Error)[]>, counts = true) {
  const requests: Record<string, URLSearchParams[]> = {}
  const client = createSupabaseClient('https://fixture.invalid', 'fixture', {
    accessToken: async () => 'fixture',
    global: {
      fetch: async (input, options) => {
        const url = new URL(String(input))
        const name = url.pathname.split('/').at(-1)!
        const key: string = name === 'get_session_roster' ? JSON.parse(String(options?.body)).p_session_id : name
        const { searchParams } = url
        const seen = requests[key] ??= []
        const rows = tables[key]
        const index = seen.length
        seen.push(searchParams)
        if (name === 'sessions' && searchParams.get('id')?.startsWith('eq.')) return Response.json(rows)
        if (name === 'get_kiosk_roster') {
          expect(searchParams.size).toBe(0)
          expect(new Headers(options?.headers).get('prefer') ?? '').not.toContain('count=')
          return Response.json(rows)
        }
        const column = name === 'get_session_roster' || name === 'enrollments' ? 'student_id' : 'id'
        expect(new Headers(options?.headers).get('prefer')).toContain('count=exact')
        expect(searchParams.get('order')).toBe(`${column}.asc`)
        const previous = rows[index - 1]
        if (previous instanceof Error) throw previous
        expect(searchParams.get(column)).toBe(index ? `gt.${previous[column]}` : null)
        const row = rows[index]
        if (row instanceof Error) return Response.json({ message: row.message }, { status: 403 })
        const range = row ? `0-0/${rows.length - index}` : '*/0'
        return Response.json(row ? [row] : [], { headers: counts ? { 'Content-Range': range } : {} })
      },
    },
  })
  vi.mocked(createClient).mockResolvedValue(client)
  return requests
}

const classes = [
  { id: 'a', name: 'Math', can_operate_today_session: true },
  { id: 'b', name: 'English', can_operate_today_session: true, can_manage_sessions: false },
  { id: 'c', name: 'Past', can_operate_today_session: false },
]
const session = { id: 's1', class_id: 'b' }
const roster = [
  { student_id: 'p1', full_name: 'Z', status: null },
  { student_id: 'p2', full_name: 'A', status: 'absent', absence_informed: false },
  { student_id: 'p3', full_name: 'A', status: 'present' },
]

describe('mobile queries with a low backend row cap', () => {
  it('loads over 1,000 observations in one snapshot with stable name ties', async () => {
    const time = '2026-10-22T13:00:00Z'
    const english = roster.map(row => ({
      absence_informed: null, late_reason: null, marked_at: row.status ? time : null, ...row,
    }))
    const extra = Array.from({ length: 1001 }, (_, i) => ({
      ...english[0], student_id: `q${String(i).padStart(4, '0')}`, full_name: 'B',
    }))
    const requests = fixture({ get_kiosk_roster: [
      { session_id: 's1', class_name: 'English', ended_at: null, roster: [...english, ...extra] },
      { session_id: 's4', class_name: 'Math', ended_at: time, roster: [
        english[0], { ...english[1], status: 'late', late_reason: 'Bus', absence_informed: null },
      ] },
    ] })
    const entries = await getMobileSignInEntries()
    expect(entries.slice(0, 2)).toMatchObject([
      { studentId: 'p2', sessions: [{ id: 's1', className: 'English' }, { id: 's4', className: 'Math' }],
        status: 'late', lateReason: 'Bus', absenceInformed: false },
      { studentId: 'p3', sessions: [{ id: 's1' }], status: 'present' },
    ])
    expect(entries.slice(2, -1).map(row => row.studentId)).toEqual(extra.map(row => row.student_id))
    expect(entries.at(-1)).toMatchObject({
      studentId: 'p1', sessions: [{ id: 's1' }, { id: 's4', closed: true }], status: null,
    })
    expect(requests.get_kiosk_roster).toHaveLength(1)
  })

  it('finds late-page classes and restores name order with stable ties on the register', async () => {
    fixture({ get_my_classes: classes })
    expect((await getMobileClasses()).map(row => row.name)).toEqual(['English', 'Math', 'Past'])
    fixture({ sessions: [session], get_my_classes: classes, s1: roster })
    expect(await getMobileSession('s1')).toMatchObject({
      classInfo: { id: 'b', canOperateTodaySession: true, canManageSessions: false },
      roster: [{ studentId: 'p2', absenceInformed: false }, { studentId: 'p3' }, { studentId: 'p1' }],
    })
  })

  it('keeps class and active filters on every page of the enrollment list', async () => {
    const requests = fixture({
      students: roster.map(row => ({ id: row.student_id, full_name: row.full_name })),
      enrollments: [{ student_id: 'p1' }, { student_id: 'p3' }],
    })
    const result = await getMobileEnrollmentData('b')
    expect(result.students.map(row => row.id)).toEqual(['p2', 'p3', 'p1'])
    expect(result.enrolledIds).toEqual(['p1', 'p3'])
    for (const query of [...requests.students, ...requests.enrollments]) expect(query.get('is_active')).toBe('eq.true')
    for (const query of requests.enrollments) expect(query.get('class_id')).toBe('eq.b')
  })

  it('continues to an empty page when counts are unavailable', async () => {
    const requests = fixture({ sessions: [session], get_my_classes: classes, s1: roster }, false)
    expect((await getMobileSession('s1'))?.roster).toHaveLength(3)
    expect(requests.s1).toHaveLength(4)
  })

  it('rejects the entire register after a late roster error', async () => {
    const tables = { sessions: [session], get_my_classes: classes, s1: [roster[0], new Error('denied')] }
    fixture(tables)
    await expect(getMobileSession('s1')).rejects.toThrow('getMobileSession roster: denied')
  })
})
