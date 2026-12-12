import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import { getParentResultSlips } from '@/lib/parent-queries'
import { createAdminClient } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'
import { getAdminResultSlips } from './result-slips'

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }))

function client(fetch: typeof globalThis.fetch) {
  return createSupabaseClient('https://fixture.invalid', 'fixture', {
    accessToken: async () => 'fixture',
    global: { fetch },
  })
}

function page(rows: unknown[], offset = 0, total = rows.length) {
  const range = rows.length ? `${offset}-${offset + rows.length - 1}` : '*'
  return Response.json(rows, { headers: { 'Content-Range': `${range}/${total}` } })
}

function fixture(
  rows: Response | ((params: URLSearchParams) => Response),
  links: Response | ((paths: string[]) => Promise<Response>),
) {
  const requests: { paths: string[]; expiresIn: number }[] = []
  vi.mocked(createClient).mockResolvedValue(client(async (input, options) => {
    const url = new URL(String(input))
    if (url.pathname === '/rest/v1/result_slips') {
      return typeof rows === 'function' ? rows(url.searchParams) : rows
    }
    const body = JSON.parse(String(options?.body))
    requests.push(body)
    return typeof links === 'function' ? links(body.paths) : links
  }))
  return requests
}

const unavailable = () => Response.json({ message: 'Unavailable' }, { status: 403 })

describe('admin result slips', () => {
  it('signs distinct paths in one request and checks the student on every slip, even for shared paths', async () => {
    const requests = fixture(page([
      { student_id: 'one', file_path: 'one/a.pdf' },
      { student_id: 'two', file_path: 'two/b.pdf' },
      { student_id: 'two', file_path: 'one/a.pdf' },
      { student_id: 'one', file_path: 'one/a.pdf' },
      { student_id: 'two', file_path: 'two/../a.pdf' },
      { student_id: 'one', file_path: null },
    ]), Response.json([
      { path: 'two/b.pdf', signedURL: null, error: 'missing' },
      { path: 'one/a.pdf', signedURL: '/file-a', error: null },
    ]))
    const results = await getAdminResultSlips()
    expect(requests).toEqual([{ expiresIn: 3600, paths: ['one/a.pdf', 'two/b.pdf'] }])
    const signed = 'https://fixture.invalid/storage/v1/file-a'
    expect(results.map(row => row.fileUrl)).toEqual([signed, null, null, signed, null, null])
    expect(results.map(row => row.hasFile)).toEqual([true, true, true, true, true, false])
    expect(results.every(row => !('file_path' in row))).toBe(true)
  })

  it('keeps slip details visible if storage fails and distinguishes no attachment', async () => {
    fixture(page([{ id: 'a', student_id: 'one', file_path: 'one/a.pdf' }]), unavailable())
    expect(await getAdminResultSlips()).toMatchObject([{ id: 'a', fileUrl: null, hasFile: true }])

    const requests = fixture(page([{ id: 'b', student_id: 'one', file_path: null }]), unavailable())
    expect(await getAdminResultSlips()).toMatchObject([{ id: 'b', fileUrl: null, hasFile: false }])
    expect(requests).toEqual([])
  })

  it('surfaces a failed list request without requesting links', async () => {
    const requests = fixture(unavailable(), unavailable())
    await expect(getAdminResultSlips()).rejects.toThrow(/^Could not load result slips\.$/)
    expect(requests).toEqual([])
  })

  it('returns an empty list for a confirmed zero total', async () => {
    const requests = fixture(page([]), unavailable())
    expect(await getAdminResultSlips()).toEqual([])
    expect(requests).toEqual([])
  })

  it('reads through short pages in stable order and limits concurrent signing batches', async () => {
    const slips = Array.from({ length: 1003 }, (_, i) => ({
      id: String(i).padStart(4, '0'), student_id: 'one', student: null,
      uploaded_at: '2026-01-01T00:00:00Z', file_path: `one/${i % 1001}.pdf`,
    }))
    const reads: URLSearchParams[] = []
    let active = 0
    let peak = 0
    const requests = fixture(params => {
      reads.push(params)
      const offset = Number(params.get('offset'))
      return page(slips.slice(offset, offset + 350), offset, slips.length)
    }, async paths => {
      peak = Math.max(peak, ++active)
      await new Promise(resolve => setImmediate(resolve))
      active--
      if (paths[0] === 'one/100.pdf') return unavailable()
      if (paths[0] === 'one/200.pdf') return Response.json(null)
      return Response.json([
        ...paths.map(path => ({ path, signedURL: `/${path}` })).reverse(),
        { path: 'one/100.pdf', signedURL: '/wrong-batch' },
      ])
    })
    const results = await getAdminResultSlips()
    expect(reads.map(p => p.get('offset'))).toEqual(['0', '350', '700'])
    expect(reads.every(p => p.get('order') === 'uploaded_at.desc,id.asc' && p.get('limit') === '1000')).toBe(true)
    expect(results.map(row => row.id)).toEqual(slips.map(row => row.id))
    expect(peak).toBe(4)
    expect(requests.every(r => r.paths.length <= 100 && r.expiresIn === 3600)).toBe(true)
    expect(requests.flatMap(r => r.paths)).toEqual(slips.slice(0, 1001).map(row => row.file_path))
    expect(results[100]).toMatchObject({ hasFile: true, fileUrl: null })
    expect(results[200]).toMatchObject({ hasFile: true, fileUrl: null })
    expect(results[1000].fileUrl).toBe('https://fixture.invalid/storage/v1/one/1000.pdf')
    expect(results[1001].fileUrl).toBe('https://fixture.invalid/storage/v1/one/0.pdf')
  })

  it.each([
    ['failed', unavailable()],
    ['missing count', Response.json([{ id: 'b' }])],
    ['null', Response.json(null, { headers: { 'Content-Range': '1-1/2' } })],
    ['truncated', page([], 1, 2)],
    ['changed total', page([{ id: 'b' }], 1, 3)],
  ] as const)('rejects a %s second page before signing any paths', async (_, response) => {
    const requests = fixture(params => params.get('offset') === '0'
      ? page([{ id: 'a', student_id: 'one', file_path: 'one/a.pdf' }], 0, 2)
      : response, unavailable())
    await expect(getAdminResultSlips()).rejects.toThrow('Could not load result slips.')
    expect(requests).toEqual([])
  })
})

it('signs only the linked child’s files with the parent expiry across batches', async () => {
  const files = Array.from({ length: 101 }, (_, i) => ({ file_path: `child/${i}.pdf` }))
  vi.mocked(createClient).mockResolvedValue(client(async input => {
    const name = new URL(String(input)).pathname.split('/').at(-1)
    if (name === 'get_parent_children') return page([{ id: 'child' }])
    if (name === 'get_parent_result_slips') return page([...files, { student_id: 'other', file_path: 'other/a.pdf' }])
    return unavailable()
  }))
  const requests: { paths: string[]; expiresIn: number }[] = []
  vi.mocked(createAdminClient).mockResolvedValue(client(async (_, options) => {
    const body = JSON.parse(String(options?.body))
    requests.push(body)
    return Response.json(body.paths.map((path: string) => ({ path, signedURL: `/${path}` })))
  }))
  const result = await getParentResultSlips('child')
  expect(requests).toEqual([
    { paths: files.slice(0, 100).map(row => row.file_path), expiresIn: 300 },
    { paths: ['child/100.pdf'], expiresIn: 300 },
  ])
  expect(result?.rows[100].fileUrl).toBe('https://fixture.invalid/storage/v1/child/100.pdf')
  expect(result?.rows[101].fileUrl).toBeNull()
})
