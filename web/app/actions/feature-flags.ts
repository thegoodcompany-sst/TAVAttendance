'use server'

import { revalidatePath } from 'next/cache'
import { featureFlagKeys } from '@/lib/feature-flags'
import { createClient, getVerifiedUser } from '@/lib/supabase/server'
import { isSuperadmin } from '@/lib/superadmin'

export async function setFeatureFlag(key: string, enabled: boolean): Promise<{ error: string | null }> {
  if (typeof enabled !== 'boolean' || !featureFlagKeys.some(flag => flag === key)) {
    return { error: 'Invalid feature setting.' }
  }
  const supabase = await createClient()
  const { data: { user }, error: authError } = await getVerifiedUser(supabase)
  if (authError || !user) return { error: 'Not authenticated.' }
  if (!(await isSuperadmin(supabase))) return { error: 'Not authorized.' }

  const { data, error } = await supabase
    .from('feature_flags')
    .update({ enabled, updated_at: new Date().toISOString() })
    .eq('key', key)
    .select('key, enabled')
    .maybeSingle()
  if (error || data?.key !== key || data.enabled !== enabled) {
    return { error: 'Could not confirm this setting. Reload to check its current value.' }
  }

  revalidatePath('/', 'layout')
  return { error: null }
}
