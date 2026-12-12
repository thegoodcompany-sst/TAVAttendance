import type { EmailOtpType } from '@supabase/supabase-js'
import type { createClient } from './supabase/client'

type Auth = Pick<ReturnType<typeof createClient>['auth'], 'setSession' | 'exchangeCodeForSession' | 'verifyOtp'>
type Invitation =
  | { access_token: string; refresh_token: string }
  | { code: string }
  | { token_hash: string; type: EmailOtpType }

const allowed = new Set<EmailOtpType>(['signup', 'invite', 'recovery', 'magiclink', 'email_change', 'email'])

export function inviteFromUrl(url: URL): Invitation | null {
  const hash = new URLSearchParams(url.hash.slice(1))
  const access_token = hash.get('access_token')
  const refresh_token = hash.get('refresh_token')
  if (access_token && refresh_token) {
    if (url.pathname === '/login' && !['signup', 'invite', 'recovery'].includes(hash.get('type') ?? '')) return null
    return { access_token, refresh_token }
  }
  if (url.pathname !== '/auth/confirm') return null
  const code = url.searchParams.get('code')
  if (code) return { code }
  const token_hash = url.searchParams.get('token_hash')
  const type = url.searchParams.get('type') as EmailOtpType | null
  return token_hash && type && allowed.has(type) ? { token_hash, type } : null
}

export function redeemInvite(auth: Auth, invite: Invitation) {
  if ('access_token' in invite) return auth.setSession(invite)
  if ('code' in invite) return auth.exchangeCodeForSession(invite.code)
  return auth.verifyOtp(invite)
}
