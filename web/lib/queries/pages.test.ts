import { describe, expect, it, vi } from 'vitest'
import { collectById, collectByKey, collectRanges } from './pages'

const row = (id: string) => ({ id })

describe('keyset pagination', () => {
  it.each(['insert', 'delete'])('keeps subsequent pages stable after an earlier %s', async change => {
    const rows = ['a', 'b', 'c'].map(row)
    const read = vi.fn(async (after?: string) => {
      if (after === 'b') {
        if (change === 'delete') rows.shift()
        else rows.unshift(row('0'))
      }
      const remaining = rows.filter(r => !after || r.id > after)
      return { data: remaining.slice(0, 2), count: remaining.length, error: null }
    })
    expect(await collectById('test', read)).toEqual(['a', 'b', 'c'].map(row))
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('stops on the first empty page without a count and supports custom keys', async () => {
    const read = vi.fn(async (after?: string) => ({
      data: after ? [] : [{ student: 'a' }], error: null,
    }))
    expect(await collectByKey('test', read, r => r.student)).toEqual([{ student: 'a' }])
    expect(read).toHaveBeenLastCalledWith('a')
  })

  it('rejects a stalled cursor and malformed data or totals', async () => {
    await expect(collectById('test', async () => ({ data: [row('a')], error: null }))).rejects.toThrow('invalid cursor')
    for (const page of [
      { data: [row('a')], count: 0 }, { data: [], count: 1 }, { data: null, count: null },
      { data: [], count: -1 }, { data: [], count: Infinity },
    ]) {
      await expect(collectById('test', async () => ({ ...page, error: null }))).rejects.toThrow('invalid page')
    }
  })
})

it('rejects a lost range count, a growing view, over-delivery and a missing page', async () => {
  for (const last of [
    { data: [2], count: null }, { data: [2], count: 3 },
    { data: [2, 3], count: 2 }, { data: [], count: 2 },
  ]) {
    await expect(collectRanges('view', async offset => ({
      ...offset ? last : { data: [1], count: 2 }, error: null,
    }))).rejects.toThrow('view:')
  }
})
