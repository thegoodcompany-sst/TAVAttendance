import { cache } from 'react'
import { getProfileNames } from './users'
import { createClient } from '@/lib/supabase/server'
import {
  auditDetail,
  auditEntityLabel,
  parseAuditCursor,
} from '@/lib/queries/activity-helpers'

export type AuditLogEntry = {
  id: string
  action: 'INSERT' | 'UPDATE' | 'DELETE'
  changedAt: string
  actorName: string
  verb: string
  entityLabel: string
  detail: string
}

const AUDIT_VERB = { INSERT: 'created', UPDATE: 'edited', DELETE: 'deleted' } as const

export async function getAuditLog({
  user,
  table,
  limit = 50,
  before,
}: {
  user?: string
  table?: string
  limit?: number
  before?: string
} = {}): Promise<AuditLogEntry[]> {
  const supabase = await createClient()
  let query = supabase
    .from('audit_log')
    .select('id, table_name, record_id, action, old_data, new_data, changed_by, changed_at')
    .order('changed_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(Math.min(Math.max(limit, 1), 100))

  if (user) query = query.eq('changed_by', user)
  if (table) query = query.eq('table_name', table)
  // Timestamp + UUID only; reject characters that could break PostgREST `.or()` filters.
  const cursor = parseAuditCursor(before)
  if (cursor) {
    query = query.or(
      `changed_at.lt.${cursor.beforeAt},and(changed_at.eq.${cursor.beforeAt},id.lt.${cursor.beforeId})`,
    )
  }

  const [{ data, error }, profiles] = await Promise.all([query, getAuditActors()])
  if (error) throw new Error(`getAuditLog: ${error.message}`)

  const actors = new Map(profiles.map(actor => [actor.id, actor.fullName]))
  const classIds = new Set<string>()
  const studentIds = new Set<string>()
  for (const row of data ?? []) {
    const snap = row.new_data ?? row.old_data ?? {}
    if (row.table_name === 'sessions' || row.table_name === 'enrollments') {
      if (snap.class_id) classIds.add(snap.class_id)
    }
    if (row.table_name === 'enrollments' || row.table_name === 'attendance_records') {
      if (snap.student_id) studentIds.add(snap.student_id)
    }
  }

  const [classes, students] = await Promise.all([
    classIds.size ? supabase.from('classes').select('id, name').in('id', [...classIds]) : null,
    studentIds.size ? supabase.from('students').select('id, full_name').in('id', [...studentIds]) : null,
  ])
  if (classes?.error) throw new Error(`getAuditLog classes: ${classes.error.message}`)
  if (students?.error) throw new Error(`getAuditLog students: ${students.error.message}`)
  const classNames = new Map<string, string>(classes?.data?.map(c => [c.id, c.name]))
  const studentNames = new Map<string, string>(students?.data?.map(s => [s.id, s.full_name]))

  // The snapshots can contain personal data. Send only the labels used by the activity log.
  return (data ?? []).map(row => ({
    id: row.id,
    action: row.action,
    changedAt: row.changed_at,
    actorName: actors.get(row.changed_by) ?? 'System',
    verb: AUDIT_VERB[row.action as keyof typeof AUDIT_VERB] ?? 'changed',
    entityLabel: auditEntityLabel(row, classNames, studentNames),
    detail: auditDetail(row),
  }))
}

export type AuditActor = { id: string; fullName: string }

export const getAuditActors = cache(async (): Promise<AuditActor[]> => {
  const profiles = await getProfileNames()
  return profiles
    .map(profile => ({ id: profile.id, fullName: profile.full_name }))
    .sort((a, b) => a.fullName.localeCompare(b.fullName))
})

export type RecentAppEvent = {
  id: string
  occurredAt: string
  platform: 'ios' | 'android' | 'web'
  eventType: 'screen_view' | 'tap' | 'error' | 'crash' | 'ops' | 'latency'
  name: string
  properties: Record<string, unknown>
}

export async function getRecentEvents({
  platform,
  type,
  limit = 50,
}: {
  platform?: string
  type?: string
  limit?: number
} = {}): Promise<RecentAppEvent[]> {
  const supabase = await createClient()
  let query = supabase
    .from('app_events')
    .select('id, occurred_at, platform, event_type, name, properties')
    .order('occurred_at', { ascending: false })
    .limit(Math.min(Math.max(limit, 1), 100))

  if (platform && ['ios', 'android', 'web'].includes(platform)) query = query.eq('platform', platform)
  if (type && ['screen_view', 'tap', 'error', 'crash', 'ops', 'latency'].includes(type)) query = query.eq('event_type', type)

  const { data, error } = await query
  if (error) throw new Error(`getRecentEvents: ${error.message}`)
  return (data ?? []).map(row => ({
    id: row.id,
    occurredAt: row.occurred_at,
    platform: row.platform,
    eventType: row.event_type,
    name: row.name,
    properties: row.properties ?? {},
  }))
}

