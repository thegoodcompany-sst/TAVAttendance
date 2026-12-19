import { NextRequest } from 'next/server'
import { beforeEach, expect, it, vi } from 'vitest'
import { DEMO_COOKIE } from '@/lib/demo/constants'
import { proxy } from './proxy'

type SetCookies = (cookies: { name: string; value: string; options?: { path: string; maxAge?: number } }[]) => void

const auth = vi.hoisted(() => ({
  getClaims: vi.fn(), getUser: vi.fn(), signOut: vi.fn(),
}))
let setCookies: SetCookies
vi.mock('@supabase/ssr', () => ({
  createServerClient: (_url: string, _key: string, options: { cookies: { setAll: SetCookies } }) => {
    setCookies = options.cookies.setAll
    return { auth }
  },
}))

const request = (path: string) => new NextRequest(new URL(path, 'https://fixture.invalid'))
beforeEach(() => {
  vi.resetAllMocks()
  auth.getUser.mockResolvedValue({ data: { user: null }, error: null })
  auth.getClaims.mockResolvedValue({ data: null, error: null })
})

it('uses one revocation-aware check on login and forwards refreshed cookie chunks', async () => {
  auth.getUser.mockImplementation(async () => {
    setCookies(['0', '1'].map(value => ({ name: `test.${value}`, value, options: { path: '/' } })))
    return { data: { user: { id: 'fixture' } }, error: null }
  })
  const response = await proxy(request('/login'))
  expect(response.headers.get('location')).toBe('https://fixture.invalid/')
  expect(response.cookies.getAll().map(c => c.name)).toEqual(['test.0', 'test.1'])
  expect(auth.getUser).toHaveBeenCalledOnce()
  expect(auth.getClaims).not.toHaveBeenCalled()
})

it.each([null, 403, 503])('keeps login reachable without signing out other sessions (%s)', async status => {
  auth.getUser.mockImplementation(async () => {
    if (status === 403) setCookies([{ name: 'expired', value: '', options: { path: '/', maxAge: 0 } }])
    return { data: { user: null }, error: status && { status } }
  })
  const response = await proxy(request('/login'))
  expect(response.headers.get('location')).toBeNull()
  expect(response.cookies.has('expired')).toBe(status === 403)
  expect(auth.signOut).not.toHaveBeenCalled()
})

it('requires claims on protected routes and carries cleared credentials through redirects', async () => {
  auth.getClaims.mockImplementationOnce(async () => {
    setCookies([{ name: 'expired', value: '', options: { path: '/', maxAge: 0 } }])
    return { data: { claims: {} }, error: { message: 'invalid signature' } }
  })
  const denied = await proxy(request('/students'))
  expect(denied.headers.get('location')).toBe('https://fixture.invalid/login')
  expect(denied.cookies.has('expired')).toBe(true)
  auth.getClaims.mockResolvedValue({ data: { claims: { sub: 'fixture' } }, error: null })
  expect((await proxy(request('/students'))).headers.get('location')).toBeNull()
  expect(auth.getClaims).toHaveBeenCalledTimes(2)
  expect(auth.getUser).not.toHaveBeenCalled()
})

it.each(['/auth/confirm', '/set-password', '/privacy'])('allows public %s without claims', async path => {
  expect((await proxy(request(path))).headers.get('location')).toBeNull()
})

it.each(['/login', '/auth/confirm', '/set-password', '/privacy'])('keeps %s reachable if verification rejects', async path => {
  auth.getUser.mockRejectedValue(new Error('user check unavailable'))
  auth.getClaims.mockRejectedValue(new Error('claims unavailable'))
  const response = await proxy(request(path))
  expect(response.status).toBe(200)
  expect(response.headers.get('location')).toBeNull()
})

it('keeps protected routes closed and forwards cleared cookies if refresh rejects', async () => {
  auth.getClaims.mockImplementationOnce(async () => {
    setCookies([{ name: 'expired', value: '', options: { path: '/', maxAge: 0 } }])
    throw new Error('refresh interrupted')
  })
  const response = await proxy(request('/students'))
  expect(response.headers.get('location')).toBe('https://fixture.invalid/login')
  expect(response.cookies.get('expired')).toMatchObject({ value: '', maxAge: 0 })
})

it('keeps demo requests isolated from authentication', async () => {
  for (const path of ['/login', '/mobile/classes']) {
    const req = request(path)
    req.cookies.set(DEMO_COOKIE, String(Date.now()))
    const response = await proxy(req)
    expect(response.headers.get('location')).toBe(path === '/login' ? 'https://fixture.invalid/' : null)
  }
  expect(auth.getClaims).not.toHaveBeenCalled()
  expect(auth.getUser).not.toHaveBeenCalled()
})
