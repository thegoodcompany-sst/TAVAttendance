import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createClient } from '@/lib/supabase/server'
import { getAdminMessageThreads, getThreadMessages } from './messages'

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))

type Row = Record<string, unknown>
type FakeQuery = Record<string, ReturnType<typeof vi.fn>>

function message(index: number, overrides: Row = {}): Row {
  return {
    id: String(index).padStart(5, '0'),
    sender_id: 'parent-1',
    recipient_id: 'admin-1',
    student_id: 'student-1',
    subject: null,
    body: `message ${index}`,
    sent_at: `2026-10-0${(index % 5) + 1}T09:00:00.000Z`,
    read_at: null,
    student: { full_name: 'Student One' },
    ...overrides,
  }
}

function profile(id: string, role: string, fullName: string): Row {
  return { id, role, full_name: fullName }
}

/** PostgREST-shaped fake: keyset filter, ordering, and a hard row cap per response. */
function mockClient(
  tables: { messages?: Row[]; profiles?: Row[] },
  cap = 1000,
  fail?: { table: string; from: number },
) {
  const queries = new Map<string, FakeQuery[]>()
  const from = vi.fn((table: string) => {
    const rows = tables[table as 'messages' | 'profiles'] ?? []
    let after: string | undefined
    let limit = cap
    let ids: string[] | null = null
    const query: FakeQuery = {
      select: vi.fn(() => query),
      order: vi.fn(() => query),
      eq: vi.fn(() => query),
      or: vi.fn(() => query),
      returns: vi.fn(() => query),
      limit: vi.fn((count: number) => { limit = Math.min(count, cap); return query }),
      gt: vi.fn((_column: string, value: string) => { after = value; return query }),
      in: vi.fn((_column: string, values: string[]) => { ids = values; return query }),
      then: vi.fn((resolve: (value: unknown) => unknown) => {
        const seen = queries.get(table) ?? []
        queries.set(table, [...seen, query])
        if (fail?.table === table && seen.length === fail.from) {
          return Promise.resolve({ data: null, error: { message: 'page unavailable' } }).then(resolve)
        }
        const matched = ids
          ? rows.filter(row => (ids as string[]).includes(row.id as string))
          : rows.filter(row => !after || (row.id as string) > after)
        return Promise.resolve({ data: matched.slice(0, limit), error: null }).then(resolve)
      }),
    }
    return query
  })
  vi.mocked(createClient).mockResolvedValue({ from } as unknown as Awaited<ReturnType<typeof createClient>>)
  return {
    from,
    profileBatchSizes: () => (queries.get('profiles') ?? []).map(query => query.in.mock.calls[0][1].length),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('admin message threads', () => {
  it('keeps threads whose only message falls beyond the first page', async () => {
    const messages = [
      ...Array.from({ length: 1100 }, (_, index) => message(index + 1)),
      message(1101, {
        sender_id: 'parent-2', recipient_id: 'admin-1', student_id: 'student-2',
        student: { full_name: 'Student Two' },
      }),
    ]
    const { from } = mockClient({
      messages,
      profiles: [profile('parent-1', 'parent', 'Parent One'), profile('parent-2', 'parent', 'Parent Two')],
    })

    const threads = await getAdminMessageThreads()

    expect(threads).toHaveLength(2)
    expect(threads.map(thread => thread.name)).toEqual(['Parent One · Student One', 'Parent Two · Student Two'])
    // Two capped pages plus the empty page that proves the scan finished.
    expect(from.mock.calls.filter(([table]) => table === 'messages')).toHaveLength(3)
  })

  it('counts unread messages past the cap and ignores centre-sent ones', async () => {
    const messages = [
      ...Array.from({ length: 1100 }, (_, index) => message(index + 1)),
      message(1101, { sender_id: 'admin-1', recipient_id: 'parent-1', read_at: null }),
      message(1102, { sender_id: 'parent-1', recipient_id: 'admin-1', read_at: '2026-10-02T09:00:00.000Z' }),
    ]
    mockClient({ messages, profiles: [profile('parent-1', 'parent', 'Parent One')] })

    const [thread] = await getAdminMessageThreads()

    expect(thread.unread).toBe(1100)
  })

  it('picks the newest message by time even though pages are read in id order', async () => {
    const messages = [
      message(1, { sent_at: '2026-10-05T09:00:00.000Z', body: 'newest' }),
      message(2, { sent_at: '2026-10-01T09:00:00.000Z', body: 'older' }),
    ]
    mockClient({ messages, profiles: [profile('parent-1', 'parent', 'Parent One')] })

    const [thread] = await getAdminMessageThreads()

    expect(thread.latest.body).toBe('newest')
  })

  it('looks participants up in batches small enough to survive the cap', async () => {
    const messages = Array.from({ length: 250 }, (_, index) => message(index + 1, {
      sender_id: `parent-${index + 1}`,
      student_id: `student-${index + 1}`,
    }))
    const profiles = Array.from({ length: 250 }, (_, index) => profile(`parent-${index + 1}`, 'parent', `Parent ${index + 1}`))
    const client = mockClient({ messages, profiles })

    const threads = await getAdminMessageThreads()

    expect(threads).toHaveLength(250)
    // 250 parents plus the shared centre account, in batches that cannot be capped.
    expect(client.profileBatchSizes()).toEqual([200, 51])
  })

  it('skips messages that belong to no thread', async () => {
    mockClient({
      messages: [
        message(1, { student_id: null }),
        message(2, { sender_id: 'admin-1', recipient_id: null }),
      ],
      profiles: [profile('parent-1', 'parent', 'Parent One')],
    })

    expect(await getAdminMessageThreads()).toEqual([])
  })

  it('fails rather than rendering the first page of threads', async () => {
    mockClient(
      { messages: Array.from({ length: 1100 }, (_, index) => message(index + 1)), profiles: [] },
      1000,
      { table: 'messages', from: 1 },
    )

    await expect(getAdminMessageThreads()).rejects.toThrow('getAdminMessageThreads: page unavailable')
  })
})

describe('thread messages', () => {
  it('reads a long conversation past the cap, oldest first', async () => {
    const messages = Array.from({ length: 1200 }, (_, index) => message(index + 1, {
      sent_at: new Date(Date.parse('2026-01-01T00:00:00Z') + index * 60_000).toISOString(),
    }))
    const { from } = mockClient({ messages })

    const thread = await getThreadMessages('student-1', 'parent-1')

    expect(thread).toHaveLength(1200)
    expect(thread[0].id).toBe('00001')
    expect(thread.at(-1)?.id).toBe('01200')
    expect(from.mock.calls.filter(([table]) => table === 'messages')).toHaveLength(3)
  })
})
