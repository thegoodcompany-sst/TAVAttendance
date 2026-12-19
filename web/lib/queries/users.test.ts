import { expect, it, vi } from 'vitest'
import { createDemoClient } from '@/lib/demo/emulator'
import { getAuditLog } from './activity'
import { getFeatureFlagSettings, getParentStudentLinks, getTeamMembers } from './users'

const { createClient } = vi.hoisted(() => ({ createClient: vi.fn() }))
vi.mock('@/lib/supabase/server', () => ({ createClient }))

const profiles = Array.from({ length: 1001 }, (_, i) => ({
  id: String(i).padStart(4, '0'),
  full_name: `Account ${i}`,
  role: 'parent',
  created_at: new Date(i * 1000).toISOString(),
}))

const client = createDemoClient({
  now: () => 0,
  tables: {
    profiles,
    parent_student_links: profiles.map(({ id }) => ({ id, parent_id: id, student_id: 'student' })),
    students: [{ id: 'student', full_name: 'Student A' }],
    classes: [{ id: 'class', name: 'English' }],
    audit_log: [{
      id: 'entry', table_name: 'enrollments', action: 'UPDATE',
      changed_by: '1000', changed_at: '2026-12-01',
      old_data: { class_id: 'class', student_id: 'student', notes: 'private' },
      new_data: { class_id: 'class', student_id: 'student', notes: 'changed' },
    }],
  },
})

it('lists accounts newest first and keeps parent links past the first 1000 rows', async () => {
  createClient.mockResolvedValue(client)
  const members = await getTeamMembers()
  expect(members).toHaveLength(1001)
  expect(members[0].id).toBe('1000')
  expect(await getParentStudentLinks()).toHaveLength(1001)
})

it('resolves names beyond the first page and omits private audit snapshots', async () => {
  createClient.mockResolvedValue(client)
  expect(await getAuditLog()).toEqual([{
    id: 'entry', actorName: 'Account 1000', action: 'UPDATE', changedAt: '2026-12-01',
    verb: 'edited', entityLabel: 'Enrolment: Student A in English', detail: 'Changed notes',
  }])
})

it('ignores impossible activity dates but applies valid leap-day and offset cursors', async () => {
  createClient.mockResolvedValue(client)
  const before = (date: string) => getAuditLog({
    before: `${date}T00:15:00.123456+08:00|aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee`,
  })
  for (const day of ['2026-02-29', '2024-02-30', '2026-04-31']) {
    expect((await before(day)).map(row => row.id)).toEqual(['entry'])
  }
  expect(await before('2024-02-29')).toEqual([])
  expect(await before('2026-04-30')).toEqual([])
})

it.each([
  ['profiles', getTeamMembers],
  ['parent_student_links', getParentStudentLinks],
  ['feature_flags', getFeatureFlagSettings],
  ['classes', getAuditLog],
  ['students', getAuditLog],
] as const)('surfaces %s failures instead of showing incomplete results', async (failedTable, read) => {
  const failed = {
    select: () => failed, order: () => failed, limit: () => failed, returns: () => failed, in: () => failed,
    data: null, error: { message: 'unavailable' },
  }
  createClient.mockResolvedValue({
    from: (table: string) => table === failedTable ? failed : client.from(table),
  })
  await expect(read()).rejects.toThrow('unavailable')
})

it('loads each small directory in one request', async () => {
  const small = createDemoClient({
    now: () => 0,
    tables: {
      profiles: profiles.slice(0, 1),
      parent_student_links: [{ id: 'link', parent_id: '0000', student_id: 'student' }],
    },
  })
  const from = vi.spyOn(small, 'from')
  createClient.mockResolvedValue(small)
  await getTeamMembers()
  await getParentStudentLinks()
  expect(from.mock.calls).toEqual([['profiles'], ['parent_student_links']])
})
