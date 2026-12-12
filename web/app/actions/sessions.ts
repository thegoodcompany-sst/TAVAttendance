'use server'

import { revalidatePath } from 'next/cache'
import { requireStaff } from '@/lib/admin'
import { NRIC_RE } from '@/lib/privacy'
import { hasFeature } from '@/lib/feature-flags'

export async function updateSessionNote(sessionId: string, notes: string): Promise<{ error: string | null }> {
  const { error: authError, supabase, enabledFlags } = await requireStaff()
  if (authError) return { error: authError }
  if (!hasFeature(enabledFlags, 'session_notes')) {
    return { error: 'Session notes are not enabled.' }
  }
  if (typeof notes !== 'string') return { error: 'Notes must be text.' }
  const trimmed = notes.trim()
  if (NRIC_RE.test(trimmed)) return { error: 'Notes must not contain an NRIC/FIN.' }
  if (trimmed.length > 4000 && Array.from(trimmed).length > 4000) {
    return { error: 'Keep session notes to 4,000 characters or fewer.' }
  }
  const { data, error } = await supabase.rpc('update_session_note', {
    p_session_id: sessionId,
    p_notes: trimmed || null,
  })
  if (error) return { error: 'Could not save the session note. Check that the register is still open.' }
  if (data?.id !== sessionId || data.notes !== (trimmed || null)) {
    return { error: 'We couldn’t confirm this note. Check the register before trying again.' }
  }
  revalidatePath('/')
  revalidatePath('/mobile', 'layout')
  revalidatePath(`/mobile/sessions/${sessionId}`)
  return { error: null }
}
