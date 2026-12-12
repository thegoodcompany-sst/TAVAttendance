import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDemoClient } from '@/lib/demo/emulator'
import { DEMO_USER_ID } from '@/lib/demo/constants'
import { inviteUser, removeUser } from './invite'

const mock = vi.hoisted(() => ({
  revalidatePath: vi.fn(),
  createClient: vi.fn(),
  createAdminClient: vi.fn(),
  getDemoClient: vi.fn(),
}))
vi.mock('next/cache', () => ({ revalidatePath: mock.revalidatePath }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/supabase/server', async original => ({
  ...await original<typeof import('@/lib/supabase/server')>(),
  createClient: mock.createClient,
}))
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: mock.createAdminClient }))
vi.mock('@/lib/demo/state', () => ({ getDemoClient: mock.getDemoClient }))

const origin = 'https://dash.thegoodcompanysg.dev'
const email = 'fixture@example.invalid'
const profile = { id: 'actor', role: 'admin', full_name: 'Staff', superadmin: true, enabled_flags: [] }
const actor = {
  auth: { getUser: vi.fn() },
  rpc: vi.fn(),
}
const admin = {
  auth: { admin: { inviteUserByEmail: vi.fn(), deleteUser: vi.fn() } },
  rpc: vi.fn(),
  from: vi.fn().mockReturnThis(),
  update: vi.fn().mockReturnThis(),
  eq: vi.fn().mockReturnThis(),
  select: vi.fn().mockReturnThis(),
  single: vi.fn(),
  maybeSingle: vi.fn(),
}
const invite = admin.auth.admin.inviteUserByEmail
const send = () => inviteUser(email, 'Fixture', 'tutor')

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('SITE_URL', origin)
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://fixture.invalid')
  vi.stubEnv('VERCEL', undefined)
  vi.stubEnv('VERCEL_ENV', undefined)
  vi.stubEnv('VERCEL_PROJECT_PRODUCTION_URL', undefined)
  mock.createClient.mockResolvedValue(actor)
  mock.createAdminClient.mockResolvedValue(admin)
  mock.getDemoClient.mockResolvedValue(null)
  actor.auth.getUser.mockResolvedValue({ data: { user: { id: 'actor' } }, error: null })
  actor.rpc.mockImplementation(async (name: string) => ({
    data: name === 'get_web_viewer' ? profile : false, error: null,
  }))
  admin.rpc.mockResolvedValue({ data: null, error: null })
  invite.mockResolvedValue({ data: { user: { id: 'invitee' } }, error: null })
  admin.single.mockResolvedValue({ data: { id: 'invitee', role: 'tutor' }, error: null })
})
afterEach(() => { vi.unstubAllEnvs() })

describe('invite redirect', () => {
  it.each([
    undefined, '', 'https://example.invalid', 'http://localhost:3000', 'http://dash.thegoodcompanysg.dev',
    `${origin}.example.invalid`, `${origin}:3000`, `${origin}/login`, `${origin}/login/..`,
    `${origin}?redirect=elsewhere`, `${origin}#fragment`, 'https://fixture@dash.thegoodcompanysg.dev',
  ])('blocks %s before using service privileges, even with a deployment URL', async site => {
    vi.stubEnv('SITE_URL', site)
    vi.stubEnv('VERCEL_PROJECT_PRODUCTION_URL', 'dash.thegoodcompanysg.dev')
    expect((await send()).error).toMatch(/SITE_URL/)
    expect(mock.createAdminClient).not.toHaveBeenCalled()
    expect(mock.revalidatePath).not.toHaveBeenCalled()
    expect(admin.rpc).not.toHaveBeenCalled()
    expect(invite).not.toHaveBeenCalled()
  })

  it('normalizes a single root slash and sends only the name in metadata', async () => {
    vi.stubEnv('SITE_URL', `${origin}/`)
    vi.stubEnv('VERCEL_ENV', 'production')
    expect(await inviteUser(` ${email} `, ' Fixture ', 'tutor')).toEqual({ error: null })
    expect(mock.revalidatePath).toHaveBeenCalledExactlyOnceWith('/users')
    expect(actor.rpc).toHaveBeenCalledExactlyOnceWith('get_web_viewer')
    expect(admin.rpc).toHaveBeenCalledExactlyOnceWith('consume_invite_rate_limit', { p_actor_id: 'actor' })
    expect(admin.rpc).toHaveBeenCalledBefore(invite)
    expect(invite).toHaveBeenCalledExactlyOnceWith(email, {
      data: { full_name: 'Fixture' }, redirectTo: `${origin}/auth/confirm`,
    })
    expect(admin.from).toHaveBeenCalledWith('profiles')
    expect(admin.update).toHaveBeenCalledWith({ role: 'tutor' })
    expect(admin.eq).toHaveBeenCalledWith('id', 'invitee')
    expect(admin.select).toHaveBeenCalledWith('id, role')
    expect(admin.single).toHaveBeenCalledOnce()
  })

  it('allows a local production build only when Auth is local and Vercel is absent', async () => {
    vi.stubEnv('SITE_URL', undefined)
    expect((await send()).error).toMatch(/SITE_URL/)
    vi.stubEnv('SITE_URL', 'http://127.0.0.1:3128')
    expect((await send()).error).toMatch(/SITE_URL/)
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:3435')
    vi.stubEnv('SITE_URL', 'http://127.0.0.1:3128/admin')
    expect((await send()).error).toMatch(/SITE_URL/)
    vi.stubEnv('SITE_URL', 'http://127.0.0.1:3128')
    vi.stubEnv('VERCEL', '1')
    expect((await send()).error).toMatch(/SITE_URL/)
    vi.stubEnv('VERCEL', undefined)
    expect(await send()).toEqual({ error: null })
    expect(mock.revalidatePath).toHaveBeenCalledExactlyOnceWith('/users')
    expect(invite).toHaveBeenCalledExactlyOnceWith(email, expect.objectContaining({
      redirectTo: 'http://127.0.0.1:3128/auth/confirm',
    }))
  })

  it('keeps the development fallback', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    vi.stubEnv('SITE_URL', undefined)
    expect(await send()).toEqual({ error: null })
    expect(mock.revalidatePath).toHaveBeenCalledExactlyOnceWith('/users')
    expect(invite).toHaveBeenCalledWith(email, expect.objectContaining({
      redirectTo: 'http://localhost:3000/auth/confirm',
    }))
  })

  it('keeps demo role assignment entirely in memory without SITE_URL', async () => {
    vi.stubEnv('SITE_URL', undefined)
    const demo = createDemoClient({
      now: Date.now, tables: { profiles: [{ id: DEMO_USER_ID, role: 'admin' }] },
    })
    mock.createClient.mockResolvedValue(demo)
    mock.getDemoClient.mockResolvedValue(demo)
    expect(await inviteUser(email, 'Fixture', 'parent')).toEqual({ error: null })
    expect(mock.revalidatePath).toHaveBeenCalledExactlyOnceWith('/users')
    expect(mock.createAdminClient).not.toHaveBeenCalled()
    expect((await demo.from('profiles').select('role').eq('full_name', 'Fixture').single()).data)
      .toEqual({ role: 'parent' })
  })
})

describe('invite authorization and outcomes', () => {
  it.each([
    undefined, null, { data: null, error: null }, { data: { user: null }, error: null },
    { data: { user: { id: 'actor' } } }, { data: { user: { id: ' ' } }, error: null },
  ])('requires an explicit successful auth response before using service privileges (%o)', async result => {
    actor.auth.getUser.mockResolvedValueOnce(result)
    expect((await send()).error).toBe('Not authenticated.')
    expect(mock.createAdminClient).not.toHaveBeenCalled()
    expect(mock.revalidatePath).not.toHaveBeenCalled()
  })

  it.each([
    { data: null, error: null }, { data: profile }, { data: { ...profile, id: 'other' }, error: null },
    { data: { ...profile, enabled_flags: [null] }, error: null },
  ])('rejects an unconfirmed or mismatched viewer before removing accounts (%o)', async result => {
    actor.rpc.mockResolvedValueOnce(result)
    expect((await removeUser('other')).error).toBeTruthy()
    expect(mock.createAdminClient).not.toHaveBeenCalled()
    expect(mock.revalidatePath).not.toHaveBeenCalled()
    expect(admin.auth.admin.deleteUser).not.toHaveBeenCalled()
  })

  it('withholds service privileges when either identity check fails to return', async () => {
    actor.auth.getUser.mockRejectedValueOnce(new Error('internal'))
    expect((await send()).error).toMatch(/verify your role/)
    actor.rpc.mockRejectedValueOnce(new Error('internal'))
    expect((await send()).error).toMatch(/verify your role/)
    expect(mock.createAdminClient).not.toHaveBeenCalled()
    expect(mock.revalidatePath).not.toHaveBeenCalled()
  })

  it('rejects malformed arguments before accessing either client', async () => {
    expect((await inviteUser(email, 'Fixture', 'unknown' as 'admin')).error).toMatch(/role/)
    expect((await inviteUser(email, ' ', 'parent')).error).toMatch(/name/)
    expect((await inviteUser('invalid', 'Fixture', 'tutor')).error).toMatch(/email/)
    expect(mock.createClient).not.toHaveBeenCalled()
    expect(mock.createAdminClient).not.toHaveBeenCalled()
    expect(mock.revalidatePath).not.toHaveBeenCalled()
  })

  it('denies an unverified session, failed role check, non-admin or unauthorized admin invite', async () => {
    actor.auth.getUser.mockResolvedValueOnce({ data: { user: { id: 'actor' } }, error: { message: 'internal' } })
    expect((await send()).error).toMatch(/authenticated/)
    actor.rpc.mockResolvedValueOnce({ data: profile, error: { message: 'internal' } })
    expect((await send()).error).toMatch(/verify your role/)
    actor.rpc.mockResolvedValueOnce({ data: { ...profile, role: 'tutor' }, error: null })
    expect((await send()).error).toMatch(/Only admins/)
    expect((await inviteUser(email, 'Fixture', 'admin')).error).toMatch(/superadmin/)
    expect(actor.rpc).toHaveBeenCalledWith('is_superadmin')
    expect(mock.createAdminClient).not.toHaveBeenCalled()
    expect(mock.revalidatePath).not.toHaveBeenCalled()
  })

  it('stops on quota errors without exposing database details', async () => {
    admin.rpc.mockResolvedValueOnce({ error: { code: '54000', message: 'internal' } })
    expect((await send()).error).toMatch(/20 invites per hour/)
    admin.rpc.mockResolvedValueOnce({ error: { code: '42501', message: 'internal' } })
    expect((await send()).error).toMatch(/Could not check/)
    admin.rpc.mockResolvedValueOnce(undefined)
    expect((await send()).error).toMatch(/Could not check/)
    expect(invite).not.toHaveBeenCalled()
    expect(mock.revalidatePath).not.toHaveBeenCalled()
  })

  it('allows the database-confirmed superadmin to assign admin only through the profile update', async () => {
    actor.rpc.mockResolvedValueOnce({ data: profile, error: null }).mockResolvedValueOnce({ data: true, error: null })
    admin.single.mockResolvedValueOnce({ data: { id: 'invitee', role: 'admin' }, error: null })
    expect(await inviteUser(email, 'Fixture', 'admin')).toEqual({ error: null })
    expect(mock.revalidatePath).toHaveBeenCalledExactlyOnceWith('/users')
    expect(actor.rpc.mock.calls).toEqual([['get_web_viewer'], ['is_superadmin']])
    expect(invite.mock.calls[0][1].data).toEqual({ full_name: 'Fixture' })
    expect(admin.update).toHaveBeenCalledWith({ role: 'admin' })
  })

  it.each([
    undefined, { data: { user: null }, error: null }, { data: { user: { id: 'invitee' } } },
    { data: null, error: { message: 'already registered' } },
  ])(
    'does not assign a role or disclose account existence on an unconfirmed invitation', async result => {
      invite.mockResolvedValueOnce(result)
      expect((await send()).error).toBe('Could not confirm the invite. Check the account list before sending another.')
      expect(admin.update).not.toHaveBeenCalled()
      expect(mock.revalidatePath).not.toHaveBeenCalled()
    },
  )

  it.each([
    undefined, { data: null, error: null }, { data: null, error: { message: 'internal' } },
    { data: { id: 'other', role: 'tutor' }, error: null }, { data: { id: 'invitee', role: 'parent' }, error: null },
    { data: { id: 'invitee', role: 'tutor' } },
  ])('reports a partial result unless the role was saved for the invitee', async result => {
    admin.single.mockResolvedValueOnce(result)
    const { error } = await send()
    expect(error).toMatch(/^Invite sent, but the role/)
    expect(error).not.toContain('internal')
    expect(mock.revalidatePath).not.toHaveBeenCalled()
  })

  it('keeps the invitation confirmation if assigning the role throws', async () => {
    admin.single.mockRejectedValueOnce(new Error('internal'))
    expect((await send()).error).toMatch(/^Invite sent, but the role/)
    expect(invite).toHaveBeenCalledOnce()
    expect(mock.revalidatePath).not.toHaveBeenCalled()
  })
})

it('prevents self-removal, unknown targets and unauthorized admin removal, and hides service errors', async () => {
  expect((await removeUser('actor')).error).toMatch(/own account/)
  admin.maybeSingle.mockResolvedValueOnce({ data: null, error: null })
  expect((await removeUser('other')).error).toMatch(/verify/)
  admin.maybeSingle.mockResolvedValueOnce({ data: { id: 'other', role: 'admin' }, error: null })
  expect((await removeUser('other')).error).toMatch(/superadmin/)
  expect(admin.auth.admin.deleteUser).not.toHaveBeenCalled()
  admin.maybeSingle.mockResolvedValueOnce({ data: { id: 'other', role: 'tutor' }, error: null })
  admin.auth.admin.deleteUser.mockResolvedValueOnce({ error: { message: 'internal' } })
  expect((await removeUser('other')).error).toBe('Could not remove the account. Refresh the list and try again.')
  expect(mock.revalidatePath).not.toHaveBeenCalled()
})

it.each([
  { data: {}, error: null },
  { data: { user: null }, error: null },
  { data: { user: { id: 'another' } }, error: null },
  { data: { user: { id: 'other' } } },
])('does not confirm removal without the requested user and a successful response', async result => {
  admin.maybeSingle.mockResolvedValueOnce({ data: { id: 'other', role: 'tutor' }, error: null })
  admin.auth.admin.deleteUser.mockResolvedValueOnce(result)
  expect((await removeUser('other')).error).toMatch(/Refresh the list/)
  expect(mock.revalidatePath).not.toHaveBeenCalled()
  expect(admin.auth.admin.deleteUser).toHaveBeenCalledExactlyOnceWith('other')
})

it('allows verified removal after the superadmin check', async () => {
  actor.rpc.mockResolvedValueOnce({ data: profile, error: null }).mockResolvedValueOnce({ data: true, error: null })
  admin.maybeSingle.mockResolvedValueOnce({ data: { id: 'other', role: 'admin' }, error: null })
  admin.auth.admin.deleteUser.mockResolvedValueOnce({ data: { user: { id: 'other' } }, error: null })
  expect(await removeUser('other')).toEqual({ error: null })
  expect(mock.revalidatePath).toHaveBeenCalledExactlyOnceWith('/users')
  expect(actor.rpc.mock.calls).toEqual([['get_web_viewer'], ['is_superadmin']])
  expect(admin.auth.admin.deleteUser).toHaveBeenCalledExactlyOnceWith('other')
})

it('confirms removal of the selected demo account in memory', async () => {
  const demo = createDemoClient({
    now: Date.now,
    tables: { profiles: [{ id: DEMO_USER_ID, role: 'admin' }, { id: 'other', role: 'tutor' }] },
  })
  mock.createClient.mockResolvedValue(demo)
  mock.createAdminClient.mockResolvedValue(demo)
  expect(await removeUser('other')).toEqual({ error: null })
  expect(mock.revalidatePath).toHaveBeenCalledExactlyOnceWith('/users')
  expect((await demo.from('profiles').select('id')).data).toEqual([{ id: DEMO_USER_ID }])
})
