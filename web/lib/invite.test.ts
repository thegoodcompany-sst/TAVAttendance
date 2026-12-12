import { expect, it, vi } from 'vitest'
import { inviteFromUrl, redeemInvite } from './invite'

const invite = (path: string) => inviteFromUrl(new URL(path, 'https://tava.invalid'))

it.each(['invite', 'signup', 'recovery'])('accepts a complete %s fragment on either landing page', type => {
  const tokens = `#access_token=fixture&refresh_token=other&type=${type}`
  for (const path of ['/login', '/auth/confirm']) {
    expect(invite(path + tokens)).toEqual({ access_token: 'fixture', refresh_token: 'other' })
  }
})

it.each([
  '/login#access_token=fixture&type=invite',
  '/login#access_token=a&refresh_token=b&type=magiclink',
  '/login?code=unused',
  '/auth/confirm?error=expired',
  '/auth/confirm?token_hash=fixture&type=arbitrary',
  '/auth/confirm?token_hash=fixture',
])('rejects invalid or out-of-scope invitation %s', link => {
  expect(invite(link)).toBeNull()
})

it('uses exactly the matching SDK call and never imports a redirect target', async () => {
  const auth = { setSession: vi.fn(), verifyOtp: vi.fn(), exchangeCodeForSession: vi.fn() }
  await redeemInvite(auth, invite('/auth/confirm?type=invite&token_hash=test&next=other')!)
  await redeemInvite(auth, invite('/auth/confirm?code=fixture')!)
  await redeemInvite(auth, invite('/login#access_token=a&refresh_token=b&type=invite')!)
  expect(auth.verifyOtp).toHaveBeenCalledExactlyOnceWith({ type: 'invite', token_hash: 'test' })
  expect(auth.exchangeCodeForSession).toHaveBeenCalledExactlyOnceWith('fixture')
  expect(auth.setSession).toHaveBeenCalledExactlyOnceWith({ access_token: 'a', refresh_token: 'b' })
})
