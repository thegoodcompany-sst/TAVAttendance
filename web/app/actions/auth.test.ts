import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getAccountProfile } from '@/lib/queries/users'
import { PASSWORD_REQUIREMENTS } from '@/lib/password'
import { DEMO_EMAIL } from '@/lib/demo/constants'
import { openDemo, setPassword, signIn, signOut } from './auth'

const mock = vi.hoisted(() => ({
  createClient: vi.fn(),
  getVerifiedUser: vi.fn(),
  demo: vi.fn(),
  endDemo: vi.fn(),
  startDemo: vi.fn(),
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/navigation', () => ({ redirect: (path: string) => { throw new Error(`Navigate to ${path}`) } }))
vi.mock('@/lib/demo/state', () => ({ isDemoRequest: mock.demo, startDemo: mock.startDemo, endDemo: mock.endDemo }))
vi.mock('@/lib/supabase/server', () => mock)
vi.mock('@/lib/queries/users', () => ({ getAccountProfile: vi.fn() }))

const auth = { signInWithPassword: vi.fn(), signOut: vi.fn(), updateUser: vi.fn() }
const account = { data: { user: { id: 'one' } }, error: null }

function form(email = 'user@example.invalid', value = 'test-only') {
  const data = new FormData()
  data.set('email', email)
  data.set('password', value)
  data.set('confirm', value)
  return data
}

beforeEach(() => {
  vi.resetAllMocks()
  mock.demo.mockResolvedValue(false)
  mock.createClient.mockResolvedValue({ auth })
  mock.getVerifiedUser.mockResolvedValue(account)
  auth.signInWithPassword.mockResolvedValue(account)
  auth.signOut.mockResolvedValue({ error: null })
  auth.updateUser.mockResolvedValue(account)
})

describe('account access', () => {
  it.each([['admin', '/'], ['parent', '/parent'], ['tutor', '/mobile/classes']])('sends %s to the right page using the verified id', async (role, path) => {
    vi.mocked(getAccountProfile).mockResolvedValue({ role, full_name: 'Fixture' })
    await expect(signIn(null, form())).rejects.toThrow(`Navigate to ${path}`)
    expect(getAccountProfile).toHaveBeenCalledWith({ auth }, 'one')
    expect(auth.signOut).not.toHaveBeenCalled()
  })

  it.each(['arrival_station', 'unknown', null])('ends a session with no web role (%s)', async role => {
    vi.mocked(getAccountProfile).mockResolvedValue(role ? { role, full_name: 'Fixture' } : null)
    expect(await signIn(null, form())).toMatch(/account/i)
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' })
  })

  it('distinguishes an unavailable role check from no access and clears the session', async () => {
    vi.mocked(getAccountProfile).mockRejectedValue(new Error('internal details'))
    expect(await signIn(null, form())).toBe('We couldn’t check your account. Please try again.')
    expect(auth.signOut).toHaveBeenCalledOnce()
  })

  it('does not display authentication details or look up a denied account', async () => {
    auth.signInWithPassword.mockResolvedValue({ data: {}, error: { status: 400, message: 'sensitive detail' } })
    expect(await signIn(null, form())).toBe('Invalid email or password.')
    auth.signInWithPassword.mockRejectedValue(new Error('network detail'))
    expect(await signIn(null, form())).toBe('We couldn’t connect to TAVA. Please try again.')
    expect(getAccountProfile).not.toHaveBeenCalled()
  })

  it.each([{ data: account.data }, { data: { user: { id: ' ' } }, error: null }])(
    'requires a confirmed account before looking up a role', async result => {
      auth.signInWithPassword.mockResolvedValueOnce(result)
      expect(await signIn(null, form())).toBe('We couldn’t connect to TAVA. Please try again.')
      expect(getAccountProfile).not.toHaveBeenCalled()
    },
  )

  it('keeps both demo entry points and sign-out isolated from real accounts', async () => {
    await expect(signIn(null, form(DEMO_EMAIL, ''))).rejects.toThrow('Navigate to /')
    await expect(openDemo()).rejects.toThrow('Navigate to /')
    expect(mock.startDemo).toHaveBeenCalledTimes(2)
    mock.demo.mockResolvedValue(true)
    expect(await signIn(null, form())).toMatch(/Sign out/)
    await expect(signOut()).rejects.toThrow('Navigate to /login')
    expect(mock.endDemo).toHaveBeenCalledOnce()
    expect(mock.createClient).not.toHaveBeenCalled()
  })

  it('does not imply a successful sign-out when the request failed', async () => {
    auth.signOut.mockResolvedValueOnce({ error: { message: 'unavailable' } })
    expect(await signOut()).toContain('Sign-out failed')
    auth.signOut.mockResolvedValueOnce({})
    expect(await signOut()).toContain('Sign-out failed')
    await expect(signOut()).rejects.toThrow('Navigate to /login')
  })
})

describe('invitation password', () => {
  const valid = 'Fixture' + 'Only4!'
  it.each(['', 'Short#1', 'lowercase123!', 'UPPERCASE123!', 'NoNumbersHere!', 'NoSymbolsHere1'])('checks the full policy on the server (%s)', async value => {
    expect(await setPassword('one', null, form('', value))).toBe(PASSWORD_REQUIREMENTS)
    expect(auth.updateUser).not.toHaveBeenCalled()
  })

  it('checks matching values, demo state and owner before updating', async () => {
    const data = form('', valid)
    data.set('confirm', 'different')
    expect(await setPassword('one', null, data)).toMatch(/do not match/)
    expect(await setPassword('two', null, form('', valid))).toMatch(/session has changed/)
    mock.getVerifiedUser.mockResolvedValueOnce({ ...account, error: { message: 'internal' } })
    expect(await setPassword('one', null, form('', valid))).toMatch(/session has changed/)
    mock.demo.mockResolvedValue(true)
    expect(await setPassword('one', null, form('', valid))).toMatch(/demo/)
    expect(auth.updateUser).not.toHaveBeenCalled()
  })

  it.each([
    undefined,
    { data: account.data },
    { data: { user: null }, error: null },
    { data: { user: { id: 'other' } }, error: null },
  ])('keeps the session open unless the save confirms the verified account', async result => {
    auth.updateUser.mockResolvedValueOnce(result)
    expect(await setPassword('one', null, form('', valid))).toMatch(/couldn’t confirm/)
    expect(auth.signOut).not.toHaveBeenCalled()
  })

  it.each([
    async () => ({ error: { message: 'internal' } }),
    async () => ({}),
    async () => { throw new Error('internal') },
  ])('preserves a confirmed save when sign-out fails or cannot be confirmed', async signOut => {
    auth.signOut.mockImplementationOnce(signOut)
    expect(await setPassword('one', null, form('', valid)))
      .toBe('Password saved. Sign out of your account before leaving this device.')
  })

  it('signs out after a successful change and surfaces unsuccessful saves', async () => {
    auth.updateUser.mockResolvedValueOnce({ error: 'unavailable' })
    expect(await setPassword('one', null, form('', valid))).toMatch(/couldn’t save/)
    expect(auth.signOut).not.toHaveBeenCalled()
    await expect(setPassword('one', null, form('', valid))).rejects.toThrow('Navigate to /login?password=updated')
    expect(auth.signOut).toHaveBeenCalledOnce()
  })
})
