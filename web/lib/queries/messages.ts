import { createClient } from '@/lib/supabase/server'
import { collectById, pagesById } from './pages'

type Message = {
  id: string
  sender_id: string | null
  subject: string | null
  body: string
  sent_at: string
  read_at: string | null
}

type InboxMessage = Omit<Message, 'subject' | 'body'> & {
  recipient_id: string | null
  student_id: string
}

type Preview = Pick<Message, 'id' | 'subject' | 'body'> & {
  student: { full_name: string } | null
}

type Thread = {
  parentId: string
  latest: InboxMessage
  unread: number
}

// Postgres can distinguish messages within the same millisecond.
function subMillis(time: string) {
  return Number((time.match(/\.\d{3}(\d{1,3})/)?.[1] ?? '').padEnd(3, '0'))
}

function chronological(a: Pick<Message, 'id' | 'sent_at'>, b: Pick<Message, 'id' | 'sent_at'>) {
  return Date.parse(a.sent_at) - Date.parse(b.sent_at)
    || subMillis(a.sent_at) - subMillis(b.sent_at)
    || a.id.localeCompare(b.id)
}

// Bound both encoded UUID lists in PostgREST URLs and simultaneous requests.
async function lookup<T extends { id: string }>(ids: string[], load: (batch: string[]) => Promise<T[]>) {
  const results = new Map<string, T>()
  const size = 100
  for (let i = 0; i < ids.length; i += 4 * size) {
    const requests = []
    for (let j = i; j < Math.min(i + 4 * size, ids.length); j += size) {
      requests.push(load(ids.slice(j, j + size)))
    }
    for (const rows of await Promise.all(requests)) {
      for (const row of rows) results.set(row.id, row)
    }
  }
  return results
}

export async function getAdminThreads() {
  const supabase = await createClient()
  const pages = pagesById<InboxMessage>('Could not load messages', after => {
    const query = supabase.from('messages')
      .select('id, sender_id, recipient_id, student_id, sent_at, read_at', { count: 'exact' })
      .not('student_id', 'is', null).order('id').limit(1000)
    return (after ? query.gt('id', after) : query).returns<InboxMessage[]>()
  })

  const threads = new Map<string, Thread>()
  const checked = new Set<string>()
  const parents = new Map<string, string>()
  for await (const messages of pages) {
    // The participant foreign keys target auth.users, so profiles need a separate lookup.
    const participants = new Set<string>()
    for (const { sender_id, recipient_id } of messages) {
      if (sender_id && !checked.has(sender_id)) participants.add(sender_id)
      if (recipient_id && !checked.has(recipient_id)) participants.add(recipient_id)
    }
    const profiles = await lookup([...participants], ids =>
      collectById<{ id: string; full_name: string }>('Could not load parent names', after => {
        const query = supabase.from('profiles').select('id, full_name', { count: 'exact' })
          .eq('role', 'parent').in('id', ids).order('id')
        return after ? query.gt('id', after) : query
      }))
    for (const id of participants) checked.add(id)
    for (const [id, profile] of profiles) parents.set(id, profile.full_name)

    for (const message of messages) {
      const parentId = message.sender_id && parents.has(message.sender_id) ? message.sender_id : message.recipient_id
      if (!parentId) continue
      const key = `${message.student_id}:${parentId}`
      const thread = threads.get(key) ?? { parentId, latest: message, unread: 0 }
      if (message.sender_id === parentId && !message.read_at) thread.unread++
      if (chronological(thread.latest, message) < 0) thread.latest = message
      threads.set(key, thread)
    }
  }

  const sorted = [...threads.values()].sort((a, b) => chronological(b.latest, a.latest))
  const previews = await lookup(sorted.map(thread => thread.latest.id), ids =>
    collectById<Preview>('Could not load message previews', after => {
      const query = supabase.from('messages')
        .select('id, subject, body, student:students(full_name)', { count: 'exact' })
        .in('id', ids).order('id')
      return (after ? query.gt('id', after) : query).returns<Preview[]>()
    }))

  return sorted.map(({ parentId, latest, unread }) => {
    const message = previews.get(latest.id)
    if (!message) throw new Error('Could not load message previews.')
    return {
      studentId: latest.student_id,
      parentId,
      studentName: message.student?.full_name || 'Unknown student',
      parentName: parents.get(parentId) || 'Parent',
      preview: [message.subject, message.body].filter(Boolean).join(' · ').slice(0, 180),
      sentAt: latest.sent_at,
      unread,
    }
  })
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function getAdminThread(studentId: string, parentId: string) {
  // The parent ID is interpolated into PostgREST filter syntax below.
  if (!UUID.test(studentId) || !UUID.test(parentId)) return null

  const supabase = await createClient()
  const [link, profile, messages] = await Promise.all([
    supabase.from('parent_student_links')
      .select('student:students(full_name)')
      .eq('student_id', studentId)
      .eq('parent_id', parentId)
      .maybeSingle<{ student: { full_name: string } | null }>(),
    supabase.from('profiles').select('full_name').eq('id', parentId).maybeSingle<{ full_name: string }>(),
    collectById<Message>('Could not load this conversation', after => {
      const query = supabase.from('messages')
        .select('id, sender_id, subject, body, sent_at, read_at', { count: 'exact' })
        .eq('student_id', studentId)
        .or(`sender_id.eq.${parentId},recipient_id.eq.${parentId}`)
        .order('id').limit(1000)
      return after ? query.gt('id', after) : query
    }),
  ])
  if (link.error) throw new Error('Could not check the parent link.')
  if (!link.data) return null
  if (profile.error) throw new Error('Could not load this conversation.')

  return {
    studentName: link.data.student?.full_name || 'Unknown student',
    parentName: profile.data?.full_name || 'Parent',
    hasUnread: messages.some(message => message.sender_id === parentId && !message.read_at),
    messages: messages.sort(chronological).map(({ sender_id, ...message }) => ({
      ...message,
      is_from_parent: sender_id === parentId,
    })),
  }
}
