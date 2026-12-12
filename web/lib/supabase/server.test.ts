import { beforeEach, expect, it, vi } from 'vitest'
import AdminLayout from '@/app/(admin)/layout'
import DangerPage from '@/app/(admin)/danger/page'
import { requireAdmin } from '@/lib/admin'
import { isFeatureEnabled } from '@/lib/feature-flags'
import { isSuperadmin } from '@/lib/superadmin'
import { createClient, getVerifiedUser } from './server'

const { createServerClient, render } = vi.hoisted(() => ({
  createServerClient: vi.fn(),
  render: new Map<unknown, Map<unknown, unknown>>(),
}))

// Vitest runs outside the Server Component renderer. Model one render's
// memoization for the zero- and one-argument reads exercised here.
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  cache: (read: (arg: unknown) => unknown) => (arg: unknown) => {
    const calls = render.get(read) ?? new Map()
    render.set(read, calls)
    if (!calls.has(arg)) calls.set(arg, read(arg))
    return calls.get(arg)
  },
}))
vi.mock('server-only', () => ({}))
vi.mock('@supabase/ssr', () => ({ createServerClient }))
vi.mock('@/lib/demo/state', () => ({ getDemoClient: async () => null, isDemoRequest: async () => false }))
vi.mock('next/headers', () => ({ cookies: async () => ({}) }))
vi.mock('next/navigation', () => ({
  redirect: (path: string) => { throw new Error(`redirect ${path}`) },
  notFound: () => { throw new Error('not found') },
}))

function signedIn(id: string) {
  const getUser = vi.fn().mockResolvedValue({ data: { user: { id } }, error: null })
  const profile = { id, full_name: 'Staff', role: 'admin', superadmin: true, enabled_flags: ['awards'] }
  const rpc = vi.fn().mockImplementation(async (name: string) => ({
    data: name === 'is_superadmin' ? true : profile, error: null,
  }))
  createServerClient.mockReturnValue({ auth: { getUser }, rpc })
  return { getUser, rpc, profile }
}

beforeEach(() => {
  render.clear()
  createServerClient.mockReset()
})

it('shares one verified identity, privilege check and flag read across a layout and page', async () => {
  const client = signedIn('first')
  await Promise.all([AdminLayout({ children: null }), DangerPage(), isFeatureEnabled('awards')])
  expect(createServerClient).toHaveBeenCalledOnce()
  expect(client.getUser).toHaveBeenCalledOnce()
  expect(client.rpc.mock.calls.map(([name]) => name).sort()).toEqual(['get_web_viewer', 'is_superadmin'])
})

it('refuses revoked sessions even when a concurrent viewer read returns a valid profile', async () => {
  const client = signedIn('first')
  await AdminLayout({ children: null })
  render.clear()
  client.getUser.mockResolvedValue({ data: { user: null }, error: new Error('revoked') })
  await expect(AdminLayout({ children: null })).rejects.toThrow('redirect /login')
  expect(client.getUser).toHaveBeenCalledTimes(2)
  expect(client.rpc).toHaveBeenCalledTimes(2)
  expect(client.rpc).toHaveBeenLastCalledWith('get_web_viewer')
})

it('does not carry a privileged identity or enabled flags into another request', async () => {
  signedIn('first')
  await AdminLayout({ children: null })
  render.clear()
  const client = signedIn('second')
  client.rpc.mockResolvedValue({ data: true, error: { message: 'unavailable' } })
  const supabase = await createClient()
  expect((await getVerifiedUser(supabase)).data.user?.id).toBe('second')
  expect(await isSuperadmin(supabase)).toBe(false)
  expect(await isFeatureEnabled('awards')).toBe(false)
  await expect(DangerPage()).rejects.toThrow('not found')
})

it('keeps the verified viewer and flags tied to the supplied client', async () => {
  const client = signedIn('first')
  const [access] = await Promise.all([requireAdmin(), AdminLayout({ children: null }), isFeatureEnabled('awards')])
  expect(access).toMatchObject({ error: null, user: { id: 'first' }, enabledFlags: ['awards'] })
  expect(access.supabase).toBe(await createClient())
  expect(client.getUser).toHaveBeenCalledOnce()
  expect(client.rpc).toHaveBeenCalledExactlyOnceWith('get_web_viewer')
  render.clear()
  const next = signedIn('second')
  next.rpc.mockResolvedValue({ data: client.profile, error: null })
  expect(await requireAdmin()).toMatchObject({ user: null, enabledFlags: null, error: expect.stringMatching(/verify/) })
})

it('surfaces profile read failures', async () => {
  const client = signedIn('first')
  client.rpc.mockResolvedValue({ data: null, error: { code: '503', message: 'unavailable' } })
  await expect(AdminLayout({ children: null })).rejects.toThrow('Could not load profile: unavailable')
})

it('starts the scoped viewer read before identity verification finishes', async () => {
  const client = signedIn('first')
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  client.getUser.mockImplementationOnce(async () => {
    await pending
    return { data: { user: { id: 'first' } }, error: null }
  })
  const page = AdminLayout({ children: null })
  await new Promise(resolve => setImmediate(resolve))
  expect(client.getUser).toHaveBeenCalledOnce()
  expect(client.rpc).toHaveBeenCalledExactlyOnceWith('get_web_viewer')
  release()
  await page
})

it.each([
  { id: 'other' }, { role: null }, { full_name: null }, { superadmin: 'true' },
  { enabled_flags: [null] }, { enabled_flags: false },
])('refuses an inconsistent viewer response %o', async invalid => {
  const client = signedIn('first')
  client.rpc.mockResolvedValue({ data: { ...client.profile, ...invalid }, error: null })
  await expect(AdminLayout({ children: null })).rejects.toThrow('Could not verify')
})
