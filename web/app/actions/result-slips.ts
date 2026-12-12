'use server'

import { revalidatePath } from 'next/cache'
import { requireAdmin } from '@/lib/admin'

export async function acknowledgeSlip(id: string): Promise<{ error: string | null }> {
  const { error: authErr, supabase, user } = await requireAdmin()
  if (authErr) return { error: authErr }

  const { data, error } = await supabase
    .from('result_slips')
    .update({ acknowledged_by: user!.id, acknowledged_at: new Date().toISOString() })
    .eq('id', id)
    .is('acknowledged_at', null)
    .select('id, acknowledged_by, acknowledged_at')
    .maybeSingle()

  revalidatePath('/result-slips')
  if (error || data?.id !== id || data.acknowledged_by !== user!.id || !data.acknowledged_at) {
    return { error: 'We couldn’t confirm your review. Check the latest status before trying again.' }
  }
  return { error: null }
}
