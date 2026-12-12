import { describe, expect, it, vi } from 'vitest'
import { EXPORT_FILES, fetchExportRows, fetchStudySpaceReferences } from './dashboard-export'

function clientFor(pages: Array<{ data: Record<string, unknown>[] | null; error: unknown; count?: number }>) {
  const query = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    in: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    range: vi.fn().mockReturnThis(),
    gt: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    overrideTypes: vi.fn().mockResolvedValue({ data: [], error: null }),
  }
  for (const page of pages) query.overrideTypes.mockResolvedValueOnce(page)
  const from = vi.fn().mockReturnValue(query)
  return { query, from, client: { from } as unknown as Parameters<typeof fetchExportRows>[0] }
}

// Model server sorting, cursors, offsets and row caps against a mutable dataset.
function mutableClient(rows: Record<string, string>[], cap: number, mutate: () => void) {
  let requests = 0
  const from = vi.fn(() => {
    if (requests++ === 1) mutate()
    let key = 'id'
    let cursorKey = 'id'
    let after: string | undefined
    let offset = 0
    let count = cap
    const query = {
      select: vi.fn().mockReturnThis(),
      order: (column: string) => { key = column; return query },
      gt: (column: string, value: string) => { cursorKey = column; after = value; return query },
      limit: (limit: number) => { count = Math.min(limit, cap); return query },
      range: (start: number, end: number) => { offset = start; count = Math.min(end - start + 1, cap); return query },
      overrideTypes: async () => ({
        data: rows.filter(row => after === undefined || row[cursorKey] > after)
          .sort((a, b) => a[key].localeCompare(b[key])).slice(offset, offset + count),
        error: null,
      }),
    }
    return query
  })
  return { from, client: { from } as unknown as Parameters<typeof fetchExportRows>[0] }
}

describe('dashboard export queries', () => {
  it.each([['students', 'delete'], ['students', 'insert'], ['feature_flags', 'delete'], ['feature_flags', 'insert']])('retains live %s rows after %s between pages', async (table, change) => {
    const key = table === 'feature_flags' ? 'key' : 'id'
    const source = Array.from({ length: 1001 }, (_, i) => ({ [key]: String(i).padStart(6, '0') }))
    const expected = [...source]
    const { client, from } = mutableClient(source, 1000, () => {
      if (change === 'delete') source.splice(999, 1)
      else source.unshift({ [key]: '-00001' })
    })
    const rows = await fetchExportRows(client, { table, columns: [key] })
    expect(rows).toEqual(expected)
    expect(new Set(rows.map(row => row[key])).size).toBe(1001)
    expect(from).toHaveBeenCalledTimes(3)
  })

  it.each(['students', 'feature_flags'])('reads %s until empty when the server cap is below 1,000', async table => {
    const key = table === 'feature_flags' ? 'key' : 'id'
    const source = Array.from({ length: 5 }, (_, i) => ({ [key]: String(i) }))
    const { client, from } = mutableClient(source, 2, () => {})
    expect(await fetchExportRows(client, { table, columns: [key] })).toEqual(source)
    expect(from).toHaveBeenCalledTimes(4)
  })

  it('paginates using a unique order and an explicit column projection', async () => {
    const firstPage = Array.from({ length: 1000 }, (_, id) => ({ id: String(id).padStart(4, '0') }))
    const { client, query } = clientFor([
      { data: firstPage, error: null },
      { data: [{ id: '1000' }], error: null },
    ])
    const rows = await fetchExportRows(client, { table: 'students', columns: ['id', 'full_name'] })
    expect(rows).toHaveLength(1001)
    expect(query.select).toHaveBeenNthCalledWith(1, 'id,full_name', { count: 'exact' })
    expect(query.order).toHaveBeenNthCalledWith(1, 'id', { ascending: true })
    expect(query.order).toHaveBeenNthCalledWith(2, 'id', { ascending: true })
    expect(query.limit).toHaveBeenCalledWith(1000)
    expect(query.gt.mock.calls).toEqual([['id', '0999'], ['id', '1000']])
    expect(query.overrideTypes).toHaveBeenCalledTimes(3)
  })

  it.each([
    ['classes', 'is_study_space', 'id'],
    ['sessions', 'class.is_study_space', 'id,class:classes!inner(is_study_space)'],
    ['enrollments', 'class.is_study_space', 'id,class:classes!inner(is_study_space)'],
    ['class_tutor_assignments', 'class.is_study_space', 'id,class:classes!inner(is_study_space)'],
    ['attendance_records', 'session.class.is_study_space', 'id,session:sessions!inner(class:classes!inner(is_study_space))'],
    ['dismissals', 'session.class.is_study_space', 'id,session:sessions!inner(class:classes!inner(is_study_space))'],
  ])('excludes Study Space at the source for %s', async (table, filter, projection) => {
    const { client, query } = clientFor([{ data: [{ id: 'first' }], error: null }])
    await fetchExportRows(client, { table, columns: ['id'] })
    expect(query.select).toHaveBeenCalledTimes(2)
    expect(query.eq.mock.calls).toEqual([[filter, false], [filter, false]])
    expect(query.select).toHaveBeenCalledWith(projection, table === 'classes' ? { count: 'exact' } : undefined)
    expect(query.eq).toHaveBeenCalledWith(filter, false)
  })

  it('fetches internal identities to exclude audit rows even without snapshots', async () => {
    const { client, query } = clientFor([
      { data: [{ id: 'study', is_study_space: true }], error: null },
      { data: [{ id: 'study-session', class_id: 'study' }], error: null },
      { data: [{ id: 'study-attendance', session_id: 'study-session' }], error: null },
      { data: [{ id: 'study-dismissal', session_id: 'study-session' }], error: null },
      { data: [{ id: 'study-enrollment', class_id: 'study' }], error: null },
      { data: [{ id: 'study-assignment', class_id: 'study' }], error: null },
    ])
    const references = await fetchStudySpaceReferences(client)
    expect(query.select).toHaveBeenNthCalledWith(1, 'id,is_study_space', { count: 'exact' })
    expect(query.select).toHaveBeenNthCalledWith(2, 'id,class_id,class:classes!inner(is_study_space)', undefined)
    expect(query.eq).toHaveBeenCalledWith('is_study_space', true)
    expect(query.eq).toHaveBeenCalledWith('class.is_study_space', true)
    expect(references.sessions).toEqual([{ id: 'study-session', class_id: 'study' }])
    expect(query.eq).toHaveBeenCalledWith('session.class.is_study_space', true)
    const { filterStudySpaceData } = await import('../dashboard-export')
    const filtered = filterStudySpaceData({ ...references, auditLog: [
      { table_name: 'attendance_records', record_id: 'study-attendance' },
      { table_name: 'dismissals', record_id: 'study-dismissal' },
      { table_name: 'enrollments', record_id: 'study-enrollment' },
      { table_name: 'class_tutor_assignments', record_id: 'study-assignment' },
    ] })
    expect(filtered.auditLog).toEqual([])
    expect(filtered.attendanceRecords).toEqual([])
    expect(filtered.dismissals).toEqual([])
  })

  it('limits the staff export to staff roles at the source', async () => {
    const { client, query } = clientFor([{ data: [{ id: 'staff' }], error: null }])
    await fetchExportRows(client, EXPORT_FILES.find(file => file.table === 'profiles')!)
    expect(query.in).toHaveBeenCalledTimes(2)
    expect(query.in).toHaveBeenCalledWith('role', ['admin', 'tutor'])
  })

  it('orders feature flags by their key rather than a nonexistent id', async () => {
    const { client, query } = clientFor([{ data: [], error: null }])
    await fetchExportRows(client, EXPORT_FILES.find(file => file.table === 'feature_flags')!)
    expect(query.order).toHaveBeenCalledWith('key', { ascending: true })
  })

  it('completes small tables in one request while detecting a missing or repeated cursor', async () => {
    const file = { table: 'students', columns: ['id'] }
    const one = { data: [{ id: 'a' }], count: 1, error: null }
    const { client, from } = clientFor([one])
    expect(await fetchExportRows(client, file)).toEqual(one.data)
    expect(from).toHaveBeenCalledTimes(1)

    for (const bad of [{}, { id: null }, { id: 'a' }]) {
      const stuck = clientFor([{ ...one, count: 2 }, { data: [bad], error: null }])
      await expect(fetchExportRows(stuck.client, file)).rejects.toThrow('Could not export students.')
      expect(stuck.from).toHaveBeenCalledTimes(2)
    }
  })

  it('fails the export rather than returning a partial dataset after a query error', async () => {
    const { client } = clientFor([
      { data: [{ id: 'first' }], error: null },
      { data: null, error: { message: 'database failure' } },
    ])
    await expect(fetchExportRows(client, { table: 'students', columns: ['id'] }))
      .rejects.toThrow('Could not export students.')
  })
})
