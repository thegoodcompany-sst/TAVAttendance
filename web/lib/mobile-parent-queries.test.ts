import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createClient, getVerifiedUser } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { getMobileClassInfo, getMobileProfile, getMobileSession, getMobileSignInEntries } from './mobile-queries'
import { getParentHome, getParentMessages, getParentResultSlips } from './parent-queries'

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn(), getVerifiedUser: vi.fn() }))
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }))

beforeEach(() => vi.clearAllMocks())

// Exercise the installed SDK's actual RPC query strings and Storage response mapping.
function fixture(responses: Record<string, unknown>) {
  const requests: { name: string; params: URLSearchParams; body: unknown; wave: number }[] = []
  let wave = 0
  let pending = false
  const client = createSupabaseClient('https://fixture.invalid', 'fixture', {
    accessToken: async () => 'fixture',
    global: {
      fetch: async (input, options) => {
        const url = new URL(String(input))
        const name = url.pathname.split('/').at(-1)!
        const body = options?.body ? JSON.parse(String(options.body)) : null
        requests.push({ name, params: url.searchParams, wave, body })
        if (!pending) {
          pending = true
          setImmediate(() => { wave++; pending = false })
        }
        await new Promise(resolve => setImmediate(resolve))
        const result = responses[name]
        if (result === undefined) throw new Error(`Unexpected request for ${name}`)
        if (result instanceof Error) return Response.json({ message: result.message }, { status: 403 })
        if (Array.isArray(result) && new Headers(options?.headers).get('prefer')?.includes('count=exact')) {
          const range = result.length ? `0-${result.length - 1}/${result.length}` : '*/0'
          return Response.json(result, { headers: { 'Content-Range': range } })
        }
        return Response.json(result)
      },
    },
  })
  vi.mocked(createClient).mockResolvedValue(client)
  vi.mocked(createAdminClient).mockResolvedValue(client)
  return requests
}

const activeClass = { id: 'c', name: 'Class', can_operate_today_session: true }
const session = { id: 's', class_id: 'c' }
const rosterRow = { student_id: 'child', full_name: 'Fixture', status: 'absent', absence_informed: false }
const child = { id: 'child', full_name: 'Fixture' }

describe('mobile attendance queries', () => {
  it('keys mobile state by verified account even when staff share a display name', async () => {
    for (const id of ['one', 'two']) {
      const requests = fixture({ get_web_viewer: {
        id, full_name: 'Staff', role: 'tutor', superadmin: false, enabled_flags: [],
      } })
      vi.mocked(getVerifiedUser).mockResolvedValueOnce({
        data: { user: { id, aud: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '' } },
        error: null,
      })
      expect(await getMobileProfile()).toEqual({ userId: id, fullName: 'Staff', role: 'tutor' })
      expect(requests.map(r => r.name)).toEqual(['get_web_viewer'])
    }
  })

  it('requests only class metadata for edit and enrollment screens', async () => {
    const requests = fixture({ get_my_classes: [activeClass] })
    expect(await getMobileClassInfo('c')).toMatchObject({ id: 'c', canOperateTodaySession: true })
    expect(requests.map(r => r.name)).toEqual(['get_my_classes'])
    expect(requests[0].params.get('id')).toBe('eq.c')
  })

  it('loads the session, authorized classes and projected roster concurrently', async () => {
    const requests = fixture({
      sessions: [session], get_my_classes: [activeClass], get_session_roster: [rosterRow],
    })
    expect(await getMobileSession('s')).toMatchObject({
      classInfo: { id: 'c' }, roster: [{ studentId: 'child', status: 'absent', absenceInformed: false }],
    })
    expect(requests.map(r => r.wave)).toEqual([0, 0, 0])
    const roster = requests.find(r => r.name === 'get_session_roster')!
    expect(roster.body).toEqual({ p_session_id: 's' })
    expect(roster.params.get('select')).toBe('student_id,full_name,status,marked_at,late_reason,absence_informed')
  })

  it('keeps invisible sessions missing and surfaces roster failures for visible sessions', async () => {
    const denied = new Error('denied')
    fixture({ sessions: [], get_my_classes: [], get_session_roster: denied })
    expect(await getMobileSession('hidden')).toBeNull()
    fixture({ sessions: [session], get_my_classes: [activeClass], get_session_roster: denied })
    await expect(getMobileSession('s')).rejects.toThrow('getMobileSession roster: denied')
  })

  it('uses one ordered request and keeps each mark paired with its class, including ended sessions', async () => {
    const first = '2026-10-02T11:30:00.123456Z'
    const middle = '2026-10-02T10:30:00Z'
    const last = '2026-10-02T11:00:00Z'
    const requests = fixture({ get_kiosk_roster: [
      { session_id: 'a', class_name: 'English', ended_at: null,
        roster: [{ ...rosterRow, marked_at: first, late_reason: null }] },
      { session_id: 'b', class_name: 'Math', ended_at: first,
        roster: [{ ...rosterRow, marked_at: middle, status: 'late', late_reason: 'Bus', absence_informed: null }] },
      { session_id: 'c', class_name: 'Science', ended_at: null,
        roster: [{ ...rosterRow, marked_at: last, status: 'late', late_reason: 'Train', absence_informed: null }] },
    ] })
    expect(await getMobileSignInEntries()).toEqual([{
      studentId: 'child', fullName: 'Fixture', status: 'late', markedAt: first,
      sessions: [
        { id: 'a', className: 'English', markedAt: first, closed: false },
        { id: 'b', className: 'Math', markedAt: middle, closed: true },
        { id: 'c', className: 'Science', markedAt: last, closed: false },
      ],
      lateReason: 'Train', absenceInformed: false,
    }])
    expect(requests.map(r => r.name)).toEqual(['get_kiosk_roster'])
    expect(requests[0].params.size).toBe(0)
  })

  const mark = { ...rosterRow, marked_at: '2026-10-02T11:00:00Z', late_reason: null }
  const group = { session_id: 'a', class_name: 'English', ended_at: null, roster: [mark] }

  it('distinguishes no sessions, an empty roster and a failed read', async () => {
    fixture({ get_kiosk_roster: [] })
    expect(await getMobileSignInEntries()).toEqual([])
    fixture({ get_kiosk_roster: [{ ...group, roster: [] }] })
    expect(await getMobileSignInEntries()).toEqual([])
    fixture({ get_kiosk_roster: new Error('denied') })
    await expect(getMobileSignInEntries()).rejects.toThrow('getMobileSignInEntries: denied')
  })

  it('rejects duplicate observations and repeated sessions', async () => {
    fixture({ get_kiosk_roster: [{ ...group, roster: [mark, mark] }] })
    await expect(getMobileSignInEntries()).rejects.toThrow('duplicate class mark')
    fixture({ get_kiosk_roster: [group, { ...group, roster: [] }] })
    await expect(getMobileSignInEntries()).rejects.toThrow('invalid session')
  })

  it('rejects malformed snapshots even after receiving a valid class', async () => {
    const next = { ...group, session_id: 'b' }
    const invalidMarks = [
      { student_id: '' }, { full_name: 'Different student' }, { status: 'unknown' },
      { marked_at: undefined }, { marked_at: null }, { marked_at: 'bad' },
      { absence_informed: 'false' }, { late_reason: undefined },
    ]
    for (const data of [
      null, {}, [group, null], [group, { ...next, roster: undefined }],
      [group, { ...next, ended_at: undefined }], [group, { ...next, class_name: null }],
      [group, { ...next, roster: [mark, null] }],
      [group, { ...next, roster: [mark, { ...mark, student_id: 'a' }] }],
      ...invalidMarks.map(change => [group, { ...next, roster: [{ ...mark, ...change }] }]),
    ]) {
      fixture({ get_kiosk_roster: data })
      await expect(getMobileSignInEntries()).rejects.toThrow('getMobileSignInEntries: invalid')
    }
  })
})

describe('parent portal queries', () => {
  const disabled = { id: 'p', role: 'parent', full_name: 'Parent', superadmin: false, enabled_flags: [] }
  const enabled = { ...disabled, enabled_flags: ['parent_portal'] }

  it('reads authorised children and the portal flag in one network round trip', async () => {
    const requests = fixture({
      get_web_viewer: enabled,
      get_parent_children: [child],
    })
    await expect(getParentHome()).resolves.toMatchObject([{ id: 'child', fullName: 'Fixture' }])
    expect(requests.map(r => r.wave)).toEqual([0, 0])
  })

  it('distinguishes a disabled portal, an unlinked account and an unexpected error', async () => {
    const denied = new Error('denied')
    fixture({ get_web_viewer: disabled, get_parent_children: denied })
    await expect(getParentHome()).resolves.toBeNull()
    fixture({ get_web_viewer: disabled, get_parent_children: [child] })
    await expect(getParentHome()).resolves.toBeNull()
    fixture({ get_web_viewer: enabled, get_parent_children: [] })
    await expect(getParentHome()).resolves.toEqual([])
    fixture({ get_web_viewer: enabled, get_parent_children: denied })
    await expect(getParentHome()).rejects.toThrow('getParentChildren: denied')
  })

  it('loads messages with the linked child check through shaped RPCs only', async () => {
    const requests = fixture({ get_parent_children: [child], get_parent_messages: [] })
    expect(await getParentMessages('child')).toMatchObject({ student: { id: 'child' }, messageRows: [] })
    expect(requests.map(r => r.name).sort()).toEqual(['get_parent_children', 'get_parent_messages'])
    expect(requests.map(r => r.wave)).toEqual([0, 0])
  })

  it('never signs a file for an unlinked child or an invalid path', async () => {
    fixture({ get_parent_children: [], get_parent_result_slips: [{ file_path: 'child/a.pdf' }] })
    expect(await getParentResultSlips('child')).toBeNull()
    fixture({
      get_parent_children: [child],
      get_parent_result_slips: ['other/a.pdf', 'child/../a.pdf', 'child/.hidden', 'child/a%2fb', null]
        .map(file_path => ({ file_path })),
    })
    const result = await getParentResultSlips('child')
    expect(result?.rows.every(row => !row.fileUrl)).toBe(true)
    expect(createAdminClient).not.toHaveBeenCalled()
  })

  it('propagates denied reads without signing or showing an empty list', async () => {
    fixture({ get_parent_children: [child], get_parent_result_slips: new Error('denied'), get_parent_messages: new Error('denied') })
    await expect(getParentResultSlips('child')).rejects.toThrow('getParentResultSlips: denied')
    await expect(getParentMessages('child')).rejects.toThrow('getParentMessages: denied')
    expect(createAdminClient).not.toHaveBeenCalled()
  })

  it('signs unique paths once after authorization and matches partial, unordered responses by path', async () => {
    const requests = fixture({
      get_parent_children: [child],
      get_parent_result_slips: ['child/a.pdf', 'child/b.pdf', 'child/a.pdf', 'other/c.pdf'].map(file_path => ({ file_path })),
      'result-slips': [
        { path: 'child/b.pdf', error: 'missing', signedURL: null },
        { path: 'child/a.pdf', error: null, signedURL: '/file-a' },
        { path: 'other/c.pdf', error: null, signedURL: '/other' },
      ],
    })
    const result = await getParentResultSlips('child')
    expect(requests.map(r => r.wave)).toEqual([0, 0, 1])
    expect(requests[2].body).toEqual({ expiresIn: 300, paths: ['child/a.pdf', 'child/b.pdf'] })
    const url = 'https://fixture.invalid/storage/v1/file-a'
    expect(result?.rows.map(row => row.fileUrl)).toEqual([url, null, url, null])
  })

  it('leaves the slip visible without a link if storage fails', async () => {
    fixture({
      get_parent_children: [child], get_parent_result_slips: [{ id: 'a', file_path: 'child/a.pdf' }],
      'result-slips': new Error('unavailable'),
    })
    expect((await getParentResultSlips('child'))?.rows).toMatchObject([{ id: 'a', fileUrl: null }])
  })
})
