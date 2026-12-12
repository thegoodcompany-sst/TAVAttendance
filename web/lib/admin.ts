import 'server-only'
import { getVerifiedViewer } from '@/lib/queries/viewer'
import { createClient } from '@/lib/supabase/server'

async function requireRole(access: 'admin' | 'staff') {
  const supabase = await createClient()
  const denied = { supabase, user: null, role: null, enabledFlags: null }
  const viewer = await getVerifiedViewer(supabase).catch(() => undefined)
  if (viewer === undefined) return { ...denied, error: 'Could not verify your role. Please try again.' } as const
  if (!viewer) return { ...denied, error: 'Not authenticated.' } as const

  const { profile, user } = viewer
  if (profile?.role === 'admin' || (access === 'staff' && profile?.role === 'tutor')) {
    return { error: null, supabase, user, role: profile.role, enabledFlags: profile.enabled_flags } as const
  }
  const error = access === 'admin' ? 'Only admins can perform this action.' : 'Only staff can perform this action.'
  return { ...denied, error } as const
}

export function requireAdmin() {
  return requireRole('admin')
}

export function requireStaff() {
  return requireRole('staff')
}
