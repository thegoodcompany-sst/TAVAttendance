'use server'

import { redirect } from 'next/navigation'
import { revalidatePath } from 'next/cache'
import { getAccountProfile } from '@/lib/queries/users'
import { PASSWORD_REQUIREMENTS, validPassword } from '@/lib/password'
import { createClient, getVerifiedUser } from '@/lib/supabase/server'
import { isDemoRequest } from '@/lib/demo/state'
import { enterDemoMode, exitDemoMode } from './demo'
import { DEMO_EMAIL, isDemoEmail } from '@/lib/demo/constants'

const unavailable = 'We couldn’t connect to TAVA. Please try again.'
const invalid = 'Invalid email or password.'

export async function signIn(_previous: string | null, form: FormData): Promise<string> {
  const email = form.get('email')
  const entered = form.get('password')
  if (typeof email !== 'string' || !email.trim()) return invalid
  if (isDemoEmail(email)) return openDemo()
  if (typeof entered !== 'string' || !entered) return invalid
  if (await isDemoRequest()) return 'Sign out of the demo before using your account.'

  let destination: string
  try {
    const client = await createClient()
    const { data, error } = await client.auth.signInWithPassword({ email: email.trim(), password: entered })
    if (error !== null || typeof data?.user?.id !== 'string' || !data.user.id.trim()) {
      return error?.status && error.status < 500 ? invalid : unavailable
    }

    const profile = await getAccountProfile(client, data.user.id).catch(() => undefined)
    switch (profile?.role) {
      case 'admin': destination = '/'; break
      case 'tutor': destination = '/mobile/classes'; break
      case 'parent': destination = '/parent'; break
      default:
        await client.auth.signOut({ scope: 'local' })
        if (profile === undefined) return 'We couldn’t check your account. Please try again.'
        return profile?.role === 'arrival_station'
          ? 'This account is for the arrival station. Please use your own account.'
          : 'This account has no website access. Please ask your centre administrator for help.'
    }
  } catch {
    return unavailable
  }
  redirect(destination)
}

export async function openDemo(): Promise<never> {
  await enterDemoMode(DEMO_EMAIL)
  redirect('/')
}

export async function signOut(): Promise<string> {
  try {
    if (await isDemoRequest()) {
      await exitDemoMode()
    } else {
      const client = await createClient()
      const { error } = await client.auth.signOut()
      if (error !== null) return 'Sign-out failed. Please try again.'
      revalidatePath('/', 'layout')
    }
  } catch {
    return 'Sign-out failed. Check your connection and try again.'
  }
  redirect('/login')
}

export async function setPassword(userId: string, _previous: string | null, form: FormData): Promise<string> {
  const entered = form.get('password')
  if (!validPassword(entered)) return PASSWORD_REQUIREMENTS
  if (entered !== form.get('confirm')) return 'Passwords do not match.'
  if (await isDemoRequest()) return 'You can’t change a password in the demo.'

  let client
  try {
    client = await createClient()
    const verified = await getVerifiedUser(client)
    if (verified?.error !== null || typeof userId !== 'string' || !userId.trim() || verified.data?.user?.id !== userId) {
      return 'Your session has changed. Reopen your invitation link.'
    }
    const saved = await client.auth.updateUser({ password: entered })
    if (saved?.error) return 'We couldn’t save this password. Try a different password or request a new link.'
    if (saved?.error !== null || saved.data?.user?.id !== userId) {
      return 'We couldn’t confirm the password change. Request a new link if you can’t sign in.'
    }
  } catch {
    return unavailable
  }

  const signOutWarning = 'Password saved. Sign out of your account before leaving this device.'
  try {
    const result = await client.auth.signOut()
    if (result?.error !== null) return signOutWarning
  } catch {
    return signOutWarning
  }
  redirect('/login?password=updated')
}
