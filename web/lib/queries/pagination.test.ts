import { describe, expect, it } from 'vitest'
import { fetchCursorPages, fetchRangePages, PAGE_SIZE } from './pagination'

type Row = { id: string; rank: number }

const rows: Row[] = Array.from({ length: 25 }, (_, index) => ({
  id: String(index).padStart(3, '0'),
  rank: index,
}))

describe('fetchCursorPages', () => {
  it('keeps reading until an empty page even when the hosted cap is smaller than the page we ask for', async () => {
    const cap = 10
    const cursors: Array<string | undefined> = []
    const result = await fetchCursorPages<Row>('test read', row => row.id, async after => {
      cursors.push(after)
      return { data: rows.filter(row => !after || row.id > after).slice(0, cap), error: null }
    })
    expect(result.map(row => row.rank)).toEqual(rows.map(row => row.rank))
    expect(cursors).toEqual([undefined, '009', '019', '024'])
  })

  it('returns an empty list without a second request when the first page is empty', async () => {
    const cursors: Array<string | undefined> = []
    const result = await fetchCursorPages<Row>('test read', row => row.id, async after => {
      cursors.push(after)
      return { data: [], error: null }
    })
    expect(result).toEqual([])
    expect(cursors).toEqual([undefined])
  })

  it('names the caller in the error it throws', async () => {
    const read = fetchCursorPages<Row>('getSomething', row => row.id, async () => ({
      data: null,
      error: { message: 'database unavailable' },
    }))
    await expect(read).rejects.toThrow('getSomething: database unavailable')
  })
})

describe('fetchRangePages', () => {
  it('advances by the rows it actually received so pages never overlap or skip', async () => {
    const cap = 10
    const ranges: Array<[number, number]> = []
    const result = await fetchRangePages<Row>('test read', async (from, to) => {
      ranges.push([from, to])
      const end = Math.min(to + 1, from + cap)
      return { data: rows.slice(from, end), error: null }
    })
    expect(result.map(row => row.rank)).toEqual(rows.map(row => row.rank))
    expect(ranges).toEqual([
      [0, PAGE_SIZE - 1],
      [10, PAGE_SIZE + 9],
      [20, PAGE_SIZE + 19],
      [25, PAGE_SIZE + 24],
    ])
  })

  it('names the caller in the error it throws', async () => {
    const read = fetchRangePages<Row>('getSummary', async () => ({
      data: null,
      error: { message: 'permission denied' },
    }))
    await expect(read).rejects.toThrow('getSummary: permission denied')
  })
})
