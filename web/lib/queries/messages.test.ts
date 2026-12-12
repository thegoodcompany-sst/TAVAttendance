import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createDemoClient } from '@/lib/demo/emulator'
import type { DemoRow } from '@/lib/demo/seed'
import { createClient } from '@/lib/supabase/server'
import { getAdminThread, getAdminThreads } from './messages'

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))

const student = '00000000-0000-4000-a000-000000000001'
const parent = '00000000-0000-4000-a000-000000000002'
const secondParent = '00000000-0000-4000-a000-000000000003'

const message = {
  student_id: student, sender_id: parent, recipient_id: null, subject: null,
  body: 'Question', sent_at: '2026-01-02T00:00:00Z', read_at: null,
}

function uuid(i: number) {
  return `10000000-0000-4000-a000-${String(i).padStart(12, '0')}`
}

function fixture({
  cap = 1000, lookupCap = cap, messages = [], profiles = [], failPage,
}: {
  cap?: number
  lookupCap?: number
  messages?: DemoRow[]
  profiles?: DemoRow[]
  failPage?: 'profiles' | 'messages' | 'previews'
} = {}) {
  const client = createDemoClient({
    now: () => 0,
    tables: {
      students: [{ id: student, full_name: 'Student' }],
      profiles: [
        { id: parent, role: 'parent', full_name: 'First parent' },
        { id: secondParent, role: 'parent', full_name: 'Other parent' },
        { id: 'centre', role: 'admin', full_name: 'Admin' },
        ...profiles,
      ],
      parent_student_links: [{ id: 'link', parent_id: parent, student_id: student }],
      messages: [
        { ...message, id: 'reply', sender_id: 'centre', recipient_id: parent, body: 'Reply', sent_at: '2026-01-04T00:00:00Z' },
        { ...message, id: 'question' },
        { ...message, id: 'other', sender_id: secondParent, body: 'Private', sent_at: '2026-01-03T00:00:00Z' },
        { ...message, id: 'read', read_at: '2026-01-01T12:00:00Z', sent_at: '2026-01-01T00:00:00Z' },
        { ...message, id: 'erased', student_id: null },
        ...messages,
      ],
    },
  })
  const requests: { table: string; columns: string; ids: readonly unknown[] }[] = []
  const from = client.from
  client.from = table => {
    const query = from(table)
    const request = { table, columns: '', ids: [] as readonly unknown[] }
    requests.push(request)
    const select = query.select.bind(query)
    query.select = (columns, options) => {
      request.columns = columns ?? '*'
      return select(columns, options).range(0, cap - 1)
    }
    const filter = query.in.bind(query)
    query.in = (column, values) => {
      request.ids = values
      return filter(column, values).range(0, lookupCap - 1)
    }
    const gt = query.gt.bind(query)
    query.gt = (column, value) => {
      const source = table === 'messages' && request.ids.length ? 'previews' : table
      if (source === failPage) return select('missing_relation(id)')
      return gt(column, value)
    }
    return query
  }
  vi.mocked(createClient).mockResolvedValue(client as unknown as Awaited<ReturnType<typeof createClient>>)
  return requests
}

describe('admin conversations', () => {
  beforeEach(() => vi.clearAllMocks())

  it('keeps conversations separate and counts incoming unread messages behind a newer reply', async () => {
    fixture()
    expect(await getAdminThreads()).toMatchObject([
      { parentId: parent, parentName: 'First parent', studentName: 'Student', preview: 'Reply', unread: 1 },
      { parentId: secondParent, parentName: 'Other parent', preview: 'Private', unread: 1 },
    ])
  })

  it('checks the current link and limits history to that parent and child in chronological order', async () => {
    fixture()
    const thread = await getAdminThread(student, parent)
    expect(thread).toMatchObject({
      studentName: 'Student', parentName: 'First parent', hasUnread: true,
      messages: [
        { id: 'read', is_from_parent: true },
        { id: 'question', is_from_parent: true },
        { id: 'reply', is_from_parent: false },
      ],
    })
    expect(await getAdminThread(student, secondParent)).toBeNull()
  })

  it('rejects invalid IDs before constructing the PostgREST filter', async () => {
    expect(await getAdminThread(student, 'malformed')).toBeNull()
    expect(await getAdminThread('malformed', parent)).toBeNull()
    expect(createClient).not.toHaveBeenCalled()
  })

  it('keeps older conversations, unread totals and latest replies across short pages', async () => {
    const messages = Array.from({ length: 1101 }, (_, i) => ({
      ...message, id: uuid(i), sent_at: '2026-01-05T00:00:00Z', body: `Note ${i}`,
    })).reverse()
    const requests = fixture({ messages, cap: 211 })
    expect(await getAdminThreads()).toMatchObject([
      { parentId: parent, preview: 'Note 1100', unread: 1102 },
      { parentId: secondParent, preview: 'Private', unread: 1 },
    ])
    const bodyReads = requests.filter(request => request.columns.includes('body'))
    expect(bodyReads.map(request => request.ids)).toEqual([[uuid(1100), 'other']])
    expect(requests.filter(request => request.table === 'profiles').flatMap(request => request.ids))
      .toEqual([parent, secondParent, 'centre'])

    const thread = await getAdminThread(student, parent)
    expect(thread?.messages.map(row => row.id)).toEqual([
      'read', 'question', 'reply', ...messages.map(row => row.id).reverse(),
    ])
  })

  it('orders equal timestamps by ID while preserving Postgres microsecond precision', async () => {
    fixture({ cap: 1, messages: [
      { ...message, id: 'b', sent_at: '2026-01-05T00:00:00.123456+00:00', body: 'Last' },
      { ...message, id: 'a', sent_at: '2026-01-05T00:00:00.123456+00:00' },
      { ...message, id: 'z', sent_at: '2026-01-05T08:00:00.12345+08:00' },
    ] })
    expect((await getAdminThreads())[0].preview).toBe('Last')
    expect((await getAdminThread(student, parent))?.messages.slice(-3).map(row => row.id))
      .toEqual(['z', 'a', 'b'])
  })

  it('bounds ID lists and follows server caps for both names and previews', async () => {
    const profiles = Array.from({ length: 232 }, (_, i) => ({
      id: uuid(i), full_name: `Parent ${i}`, role: 'parent',
    }))
    const requests = fixture({
      profiles, lookupCap: 27,
      messages: profiles.map(({ id }, i) => ({ ...message, id: uuid(i + 500), sender_id: id, body: `Note ${i}` })),
    })
    const threads = await getAdminThreads()
    expect(threads).toHaveLength(profiles.length + 2)
    expect(threads.slice(2).map(row => [row.parentName, row.preview]))
      .toEqual(profiles.map(({ full_name }, i) => [full_name, `Note ${i}`]).reverse())
    for (const { ids } of requests) {
      expect(encodeURIComponent(ids.join(',')).length).toBeLessThan(4000)
    }
  })

  it.each(['messages', 'profiles', 'previews'] as const)('rejects a failed %s page without showing partial results', async failPage => {
    fixture({ failPage, cap: failPage === 'messages' ? 1 : 1000, lookupCap: 1 })
    await expect(getAdminThreads()).rejects.toThrow('Could not load')
    if (failPage === 'messages') await expect(getAdminThread(student, parent)).rejects.toThrow('Could not load')
  })
})
