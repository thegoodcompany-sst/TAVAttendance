import { cache } from 'react'
import { createClient, getVerifiedUser } from '@/lib/supabase/server'

type Viewer = {
  id: string
  role: string
  full_name: string
  superadmin: boolean
  enabled_flags: string[]
}

type ServerClient = Awaited<ReturnType<typeof createClient>>

export const getWebViewer = cache(async (client: ServerClient): Promise<Viewer | null> => {
  const { data, error } = await client.rpc('get_web_viewer')
  if (error !== null) throw new Error(`Could not load profile: ${error?.message ?? 'invalid response'}`)
  if (data === null) return null
  if (!data || typeof data.id !== 'string' || typeof data.role !== 'string'
    || typeof data.full_name !== 'string' || typeof data.superadmin !== 'boolean'
    || !Array.isArray(data.enabled_flags) || !data.enabled_flags.every((key: unknown) => typeof key === 'string')) {
    throw new Error('Could not verify the signed-in profile')
  }
  return data
})

export const getVerifiedViewer = cache(async (actionClient?: ServerClient) => {
  const client = actionClient ?? await createClient()
  // The database scopes the profile to auth.uid(). A revoked session must
  // still go to sign-in, even if its earlier profile lookup succeeded.
  const [auth, viewer] = await Promise.allSettled([getVerifiedUser(client), getWebViewer(client)])
  if (auth.status === 'rejected') throw auth.reason
  const user = auth.value?.data?.user
  if (auth.value?.error !== null || typeof user?.id !== 'string' || !user.id.trim()) return null
  if (viewer.status === 'rejected') throw viewer.reason
  if (viewer.value && viewer.value.id !== user.id) throw new Error('Could not verify the signed-in profile')
  return { user, profile: viewer.value }
})
