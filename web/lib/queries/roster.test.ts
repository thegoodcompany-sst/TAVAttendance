import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import { createClient } from '@/lib/supabase/server'
import { attendanceDate, getTodayRoster } from './attendance'

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))

function fixture(...responses: Response[]) {
  const requests: URLSearchParams[] = []
  const client = createSupabaseClient('https://fixture.invalid', 'fixture', {
    accessToken: async () => 'fixture',
    global: {
      fetch: async (input, options) => {
        const url = new URL(String(input))
        expect(url.pathname).toBe('/rest/v1/rpc/get_roster_for_date')
        expect(options?.method).toBe('POST')
        expect(JSON.parse(String(options?.body))).toEqual({ p_date: attendanceDate() })
        expect(new Headers(options?.headers).get('prefer')).toContain('count=exact')
        requests.push(url.searchParams)
        const response = responses.shift()
        if (!response) throw new Error('Unexpected page')
        return response
      },
    },
  })
  vi.mocked(createClient).mockResolvedValue(client)
  return requests
}

const page = (range: string, rows: unknown[], status = 206) =>
  Response.json(rows, { status, headers: { 'Content-Range': range } })

describe('roster RPC pagination', () => {
  it('advances by the returned row count when the hosted cap is smaller than requested', async () => {
    const rows = ['absent', 'late', 'late', 'present', null].map((status, index) => ({
      student_id: String(index), full_name: 'Same', class_names: null, status, marked_at: null,
    }))
    const requests = fixture(
      page('0-1/5', rows.slice(0, 2)),
      page('2-3/5', rows.slice(2, 4)),
      page('4-4/5', rows.slice(4)),
    )
    expect(await getTodayRoster()).toEqual(rows.map(row => ({
      studentId: row.student_id, fullName: 'Same', classNames: [], status: row.status, markedAt: null,
    })))
    expect(requests.map(q => q.get('offset'))).toEqual(['0', '2', '4'])
    for (const query of requests) {
      expect(query.get('select')).toBe('*')
      expect(query.get('order')).toBe('full_name.asc,student_id.asc')
      expect(query.get('limit')).toBe('1000')
    }
  })

  it('orders equal names by student ID across pages and stops at the exact total', async () => {
    const student = { full_name: 'Same', class_names: ['One', 'Two'], status: null, marked_at: null }
    const requests = fixture(
      page('0-0/2', [{ ...student, student_id: 'a' }]),
      page('1-1/2', [{ ...student, student_id: 'b' }]),
    )
    expect(await getTodayRoster()).toEqual(['a', 'b'].map(studentId => ({
      studentId, fullName: 'Same', classNames: ['One', 'Two'], status: null, markedAt: null,
    })))
    expect(requests.map(q => q.get('offset'))).toEqual(['0', '1'])
    for (const query of requests) expect(query.get('order')).toBe('full_name.asc,student_id.asc')
  })

  it('finishes ordinary and empty days in one request each', async () => {
    const ordinary = fixture(page('0-0/1', [{
      student_id: 'a', full_name: 'A', class_names: ['One'], status: 'present', marked_at: '2026-10-22T11:00:00Z',
    }], 200))
    expect(await getTodayRoster()).toMatchObject([{ studentId: 'a', status: 'present', markedAt: '2026-10-22T11:00:00Z' }])
    expect(ordinary).toHaveLength(1)
    const empty = fixture(page('*/0', [], 200))
    expect(await getTodayRoster()).toEqual([])
    expect(empty).toHaveLength(1)
  })

  it('rejects missing counts, changed rosters, stalled pages and late errors', async () => {
    fixture(page('0-0/*', [{ status: 'present' }]))
    await expect(getTodayRoster()).rejects.toThrow('invalid page')
    for (const response of [page('1-1/3', [{ status: null }]), page('*/2', [])]) {
      fixture(page('0-0/2', [{ status: 'late' }]), response)
      await expect(getTodayRoster()).rejects.toThrow('incomplete or changed result')
    }
    fixture(page('0-0/2', [{ status: 'late' }]), Response.json({ message: 'Unavailable' }, { status: 403 }))
    await expect(getTodayRoster()).rejects.toThrow('Unavailable')
  })
})
