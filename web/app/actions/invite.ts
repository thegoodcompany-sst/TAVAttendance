'use server'

import 'server-only'
import { revalidatePath } from 'next/cache'
import { getDemoClient } from '@/lib/demo/state'
import { requireAdmin } from '@/lib/admin'
import { createAdminClient } from '@/lib/supabase/admin'
import { isSuperadmin } from '@/lib/superadmin'

const productionOrigin = 'https://dash.thegoodcompanysg.dev'

function loopbackOrigin(value?: string) {
  if (!value || !URL.canParse(value)) return null
  const { protocol, hostname, origin } = new URL(value)
  if (protocol !== 'http:' && protocol !== 'https:') return null
  if (!['localhost', '127.0.0.1', '[::1]'].includes(hostname)) return null
  return value === origin || value === `${origin}/` ? origin : null
}

function resolveSiteUrl() {
  const site = process.env.SITE_URL
  if (site === productionOrigin || site === `${productionOrigin}/`) return productionOrigin
  if (process.env.VERCEL || process.env.VERCEL_ENV || process.env.VERCEL_PROJECT_PRODUCTION_URL) return null

  // Local next start also sets NODE_ENV=production. Only allow a local
  // redirect in that build when the Auth service itself is on loopback.
  if (process.env.NODE_ENV === 'production') {
    return loopbackOrigin(process.env.NEXT_PUBLIC_SUPABASE_URL) && loopbackOrigin(site)
  }
  return loopbackOrigin(site || 'http://localhost:3000')
}

export async function inviteUser(
  email: string,
  fullName: string,
  role: 'admin' | 'tutor' | 'parent'
): Promise<{ error: string | null }> {
  // SP-04: runtime guard — TypeScript types are stripped at runtime so a raw
  // POST could supply an arbitrary string. Reject anything not in the allowed
  // set before any DB interaction.
  if (!(['admin', 'tutor', 'parent'] as string[]).includes(role)) {
    return { error: 'Invalid role.' }
  }

  if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+$/.test(email.trim())) {
    return { error: 'Enter a valid email address.' }
  }
  if (typeof fullName !== 'string' || !fullName.trim()) return { error: 'Enter a name.' }

  const { supabase: serverClient, user, error: authError } = await requireAdmin()
  if (authError) return { error: authError }
  if (role === 'admin' && !(await isSuperadmin(serverClient))) {
    return { error: 'Only the superadmin can invite another admin account.' }
  }

  const siteUrl = resolveSiteUrl()
  // The in-memory emulator never sends mail and needs no redirect.
  const adminClient = siteUrl ? await createAdminClient() : await getDemoClient()
  if (!adminClient) return { error: 'Invites are unavailable. Ask the administrator to check SITE_URL.' }

  // PDPA-PR3: rate-limit invites to curb email enumeration by a compromised
  // admin. The service-only RPC serializes count + insert per actor, closing
  // the parallel-request race while keeping the raw event table off clients.
  const quota = await adminClient.rpc('consume_invite_rate_limit', {
    p_actor_id: user.id,
  })
  if (quota?.error !== null) {
    if (quota?.error?.code === '54000') {
      return { error: 'Invite rate limit reached. Please try again later (max 20 invites per hour).' }
    }
    return { error: 'Could not check the invite limit. Please try again.' }
  }

  const invitation = await adminClient.auth.admin.inviteUserByEmail(email.trim(), {
    // Role is assigned authoritatively below. Never copy a privileged role into
    // user-editable metadata, even though handle_new_user currently ignores it.
    data: { full_name: fullName.trim() },
    redirectTo: siteUrl ? `${siteUrl}/auth/confirm` : undefined,
  })

  const invitedId = invitation?.data?.user?.id
  if (invitation?.error !== null || typeof invitedId !== 'string' || !invitedId.trim()) {
    return { error: 'Could not confirm the invite. Check the account list before sending another.' }
  }

  // The handle_new_user trigger creates every invited user as 'parent' (least
  // privilege) because metadata role is no longer trusted (migration 016). Set
  // the intended role authoritatively here — the service-role client bypasses RLS.
  const unconfirmedRole = {
    error: 'Invite sent, but the role could not be confirmed. Check the account before sending another invite.',
  }
  try {
    const assigned = await adminClient
      .from('profiles')
      .update({ role })
      .eq('id', invitedId)
      .select('id, role')
      .single()
    if (assigned?.error !== null || assigned.data?.id !== invitedId || assigned.data.role !== role) {
      return unconfirmedRole
    }
  } catch {
    return unconfirmedRole
  }

  revalidatePath('/users')
  return { error: null }
}

export async function removeUser(userId: string): Promise<{ error: string | null }> {
  const { supabase: serverClient, user, error: authError } = await requireAdmin()
  if (authError) return { error: authError }

  if (user.id === userId) return { error: 'You cannot remove your own account.' }
  if (typeof userId !== 'string' || !userId.trim()) return { error: 'Invalid account.' }

  const adminClient = await createAdminClient()

  // Guard: a plain admin must not be able to delete another admin (or the
  // superadmin who controls feature flags). Only the superadmin may remove admins.
  const { data: target, error: targetError } = await adminClient
    .from('profiles')
    .select('id, role')
    .eq('id', userId)
    .maybeSingle()
  if (targetError !== null || target?.id !== userId || !target.role) {
    return { error: 'Could not verify the account. Refresh the list and try again.' }
  }
  if (target.role === 'admin' && !(await isSuperadmin(serverClient))) {
    return { error: 'Only the superadmin can remove another admin account.' }
  }

  const removal = await adminClient.auth.admin.deleteUser(userId)
  if (removal?.error) {
    return { error: 'Could not remove the account. Refresh the list and try again.' }
  }
  if (removal?.error !== null || removal.data?.user?.id !== userId) {
    return { error: 'Could not confirm removal. Refresh the list before trying again.' }
  }
  revalidatePath('/users')
  return { error: null }
}
