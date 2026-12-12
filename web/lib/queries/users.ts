import { createClient } from '@/lib/supabase/server'
import { collectById } from './pages'

export type TeamMember = {
  id: string
  full_name: string
  role: string
  created_at: string
}

export async function getAccountProfile(client: Awaited<ReturnType<typeof createClient>>, userId: string) {
  const { data, error } = await client
    .from('profiles')
    .select('role, full_name')
    .eq('id', userId)
    .maybeSingle<Pick<TeamMember, 'role' | 'full_name'>>()
  if (error) throw new Error(`Could not load profile: ${error.message}`)
  return data
}

export type ParentStudentLink = { id: string; parent_id: string; student_id: string }

export type FlagRow = {
  key: string
  enabled: boolean
  description: string | null
  updated_at: string
}

// A truncated link list would make an existing parent look unlinked.
async function directoryRows<T extends { id: string }>(
  table: 'profiles' | 'parent_student_links',
  columns: string,
): Promise<T[]> {
  const supabase = await createClient()
  return collectById<T>(`Could not load ${table}`, after => {
    let query = supabase.from(table).select(columns, { count: 'exact' }).order('id').limit(1000)
    if (after) query = query.gt('id', after)
    return query.returns<T[]>()
  })
}

export function getProfileNames() {
  return directoryRows<Pick<TeamMember, 'id' | 'full_name'>>('profiles', 'id, full_name')
}

export async function getTeamMembers() {
  const members = await directoryRows<TeamMember>('profiles', 'id, full_name, role, created_at')
  return members.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
}

export function getParentStudentLinks() {
  return directoryRows<ParentStudentLink>('parent_student_links', 'id, parent_id, student_id')
}

export async function getFeatureFlagSettings(): Promise<FlagRow[]> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('feature_flags')
    .select('key, enabled, description, updated_at')
    .order('key')
  if (error) throw new Error(`Could not load feature flags: ${error.message}`)
  return data ?? []
}
