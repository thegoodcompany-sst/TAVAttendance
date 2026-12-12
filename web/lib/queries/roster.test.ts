import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import { createClient } from '@/lib/supabase/server'
import { attendanceDate, getTodayRoster, getTodayRosterCounts } from './attendance'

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
  it('keeps the Today projection to status on every page and advances by the returned row count', async () => {
    const requests = fixture(
      page('0-1/5', [{ status: 'absent' }, { status: 'late' }]),
      page('2-3/5', [{ status: 'late' }, { status: 'present' }]),
      page('4-4/5', [{ status: null }]),
    )
    expect(await getTodayRosterCounts()).toEqual({
      totalExpected: 5, presentCount: 1, lateCount: 2, absentCount: 1, notHereCount: 1,
    })
    expect(requests.map(q => q.get('offset'))).toEqual(['0', '2', '4'])
    for (const query of requests) {
      expect(query.get('select')).toBe('status')
      expect(query.get('order')).toBe('status.asc')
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
    const ordinary = fixture(page('0-0/1', [{ status: 'present' }], 200))
    expect(await getTodayRosterCounts()).toMatchObject({ totalExpected: 1, presentCount: 1 })
    expect(ordinary).toHaveLength(1)
    const empty = fixture(page('*/0', [], 200))
    expect(await getTodayRoster()).toEqual([])
    expect(empty).toHaveLength(1)
  })

  it('rejects missing counts, changed rosters, stalled pages and late errors', async () => {
    fixture(page('0-0/*', [{ status: 'present' }]))
    await expect(getTodayRosterCounts()).rejects.toThrow('invalid page')
    for (const response of [page('1-1/3', [{ status: null }]), page('*/2', [])]) {
      fixture(page('0-0/2', [{ status: 'late' }]), response)
      await expect(getTodayRosterCounts()).rejects.toThrow('incomplete or changed result')
    }
    fixture(page('0-0/2', [{ status: 'late' }]), Response.json({ message: 'Unavailable' }, { status: 403 }))
    await expect(getTodayRosterCounts()).rejects.toThrow('Unavailable')
  })
})
