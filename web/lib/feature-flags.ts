import { getWebViewer } from '@/lib/queries/viewer'
import { createClient } from '@/lib/supabase/server'

export const featureFlagKeys = [
  'parent_portal', 'push_notifications', 'student_photos', 'study_space_tracking',
  'test_mode', 'session_notes', 'qr_sign_in', 'awards', 'analytics',
  'retrospective_sessions', 'nfc_sign_in',
] as const

export type FeatureFlagKey = (typeof featureFlagKeys)[number]

export function hasFeature(enabledFlags: readonly string[], key: FeatureFlagKey): boolean {
  return enabledFlags.includes(key)
}

export async function isFeatureEnabled(key: FeatureFlagKey): Promise<boolean> {
  const viewer = await createClient().then(getWebViewer).catch(() => null)
  return viewer !== null && hasFeature(viewer.enabled_flags, key)
}
