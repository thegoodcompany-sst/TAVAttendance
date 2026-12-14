import { createClient } from '@/lib/supabase/server'
import { fetchCursorPages, PAGE_SIZE } from '@/lib/queries/pagination'

type Supabase = Awaited<ReturnType<typeof createClient>>

export type AdminMessageRow = {
  id: string
  sender_id: string | null
  recipient_id: string | null
  student_id: string | null
  subject: string | null
  body: string
  sent_at: string
  read_at: string | null
  student: { full_name: string } | null
}

export type AdminMessageThread = {
  key: string
  studentId: string
  parentId: string
  name: string
  latest: AdminMessageRow
  unread: number
}

// Participant lookups are batched: one `.in()` list long enough to overflow the
// API row cap would be truncated, and a URL that long is fragile anyway.
const PROFILE_BATCH_SIZE = 200

/** Newest first with a unique tie-break so "latest message" never depends on row order. */
function newestFirst(a: AdminMessageRow, b: AdminMessageRow): number {
  return b.sent_at.localeCompare(a.sent_at) || b.id.localeCompare(a.id)
}

async function fetchAllMessages(supabase: Supabase): Promise<AdminMessageRow[]> {
  return fetchCursorPages<AdminMessageRow>('getAdminMessageThreads', row => row.id, (after) => {
    const query = supabase
      .from('messages')
      .select('id, sender_id, recipient_id, student_id, subject, body, sent_at, read_at, student:students(full_name)')
      .order('id', { ascending: true })
      .limit(PAGE_SIZE)
    return (after ? query.gt('id', after) : query).returns<AdminMessageRow[]>()
  })
}

async function fetchProfiles(supabase: Supabase, ids: string[]) {
  const profiles = new Map<string, { role: string; name: string }>()
  for (let index = 0; index < ids.length; index += PROFILE_BATCH_SIZE) {
    const batch = ids.slice(index, index + PROFILE_BATCH_SIZE)
    // bounded: Each batch contains at most 200 profile IDs.
    const { data } = await supabase.from('profiles').select('id, role, full_name').in('id', batch)
    for (const profile of data ?? []) profiles.set(profile.id, { role: profile.role, name: profile.full_name })
  }
  return profiles
}

/**
 * One row per centre ↔ parent thread, over every message rather than the first
 * API page of them: an unbounded select silently drops the tail, which loses
 * threads entirely once a centre passes the row cap.
 */
export async function getAdminMessageThreads(): Promise<AdminMessageThread[]> {
  const supabase = await createClient()
  const messages = (await fetchAllMessages(supabase)).sort(newestFirst)

  const participantIds = [...new Set(messages.flatMap(m => [m.sender_id, m.recipient_id].filter((id): id is string => Boolean(id))))]
  const profiles = await fetchProfiles(supabase, participantIds)

  const threads = new Map<string, AdminMessageThread>()
  for (const m of messages) {
    if (!m.student_id) continue
    const parentId = m.sender_id && profiles.get(m.sender_id)?.role === 'parent' ? m.sender_id : m.recipient_id
    if (!parentId) continue
    const key = `${m.student_id}:${parentId}`
    const existing = threads.get(key)
    const isUnread = m.read_at === null && m.sender_id === parentId
    if (!existing) {
      const parentName = profiles.get(parentId)?.name ?? 'Parent'
      const studentName = m.student?.full_name ?? 'Unknown student'
      threads.set(key, {
        key,
        studentId: m.student_id,
        parentId,
        name: `${parentName} · ${studentName}`,
        latest: m,
        unread: isUnread ? 1 : 0,
      })
    } else if (isUnread) {
      existing.unread += 1
    }
  }

  return [...threads.values()]
}

export type ThreadMessageRow = {
  id: string
  sender_id: string | null
  subject: string | null
  body: string
  sent_at: string
}

/** Oldest first, with a unique tie-break so bubbles never reorder between loads. */
function oldestFirst(a: ThreadMessageRow, b: ThreadMessageRow): number {
  return a.sent_at.localeCompare(b.sent_at) || a.id.localeCompare(b.id)
}

/** Every message in one centre ↔ parent thread, oldest first. */
export async function getThreadMessages(studentId: string, parentId: string): Promise<ThreadMessageRow[]> {
  const supabase = await createClient()
  const rows = await fetchCursorPages<ThreadMessageRow>('getThreadMessages', row => row.id, (after) => {
    const query = supabase
      .from('messages')
      .select('id, sender_id, subject, body, sent_at')
      .eq('student_id', studentId)
      .or(`sender_id.eq.${parentId},recipient_id.eq.${parentId}`)
      .order('id', { ascending: true })
      .limit(PAGE_SIZE)
    return after ? query.gt('id', after) : query
  })
  return rows.sort(oldestFirst)
}
