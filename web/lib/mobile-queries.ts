import { cache } from 'react'
import { createClient } from '@/lib/supabase/server'
import { collectById, collectByKey } from '@/lib/queries/pages'
import { getAllStudents } from '@/lib/queries/students'
import { getVerifiedViewer } from '@/lib/queries/viewer'
import type { AttendanceStatus } from '@/lib/status'

type MobileProfile = {
  userId: string
  role: string
  fullName: string
}

export const getMobileProfile = cache(async (): Promise<MobileProfile | null> => {
  const viewer = await getVerifiedViewer()
  if (!viewer?.profile) return null
  return { userId: viewer.user.id, role: viewer.profile.role, fullName: viewer.profile.full_name }
})

export type MobileClass = {
  id: string
  name: string
  subject: string | null
  level: string | null
  scheduleDay: string | null
  scheduleTime: string | null
  durationMinutes: number
  recurrenceRule: string | null
  recurrenceEndDate: string | null
  canManageSessions: boolean
  canOperateTodaySession: boolean
}

export type MobileSession = {
  id: string
  classId: string
  sessionDate: string
  notes: string | null
  startedAt: string | null
  endedAt: string | null
}

export type MobileRosterEntry = {
  studentId: string
  fullName: string
  status: AttendanceStatus
  markedAt: string | null
  lateReason: string | null
  absenceInformed: boolean | null
}

type Client = Awaited<ReturnType<typeof createClient>>
type ClassRow = {
  id: string
  name: string
  can_operate_today_session: boolean
  subject: string | null
  level: string | null
  schedule_day: string | null
  schedule_time: string | null
  duration_minutes: number
  recurrence_rule: string | null
  recurrence_end_date: string | null
  can_manage_sessions: boolean
}
type SessionRow = {
  id: string
  class_id: string
  ended_at: string | null
  session_date: string
  notes: string | null
  started_at: string | null
}
type RosterRow = {
  student_id: string
  full_name: string
  status: AttendanceStatus
  marked_at: string | null
  late_reason: string | null
  absence_informed: boolean | null
}

function mobileClass(row: ClassRow): MobileClass {
  return {
    id: row.id,
    name: row.name,
    subject: row.subject,
    level: row.level,
    scheduleDay: row.schedule_day,
    scheduleTime: row.schedule_time,
    durationMinutes: row.duration_minutes,
    recurrenceRule: row.recurrence_rule,
    recurrenceEndDate: row.recurrence_end_date,
    canManageSessions: row.can_manage_sessions === true,
    canOperateTodaySession: row.can_operate_today_session === true,
  }
}

function mobileSession(row: SessionRow): MobileSession {
  return {
    id: row.id,
    classId: row.class_id,
    sessionDate: row.session_date,
    notes: row.notes,
    startedAt: row.started_at,
    endedAt: row.ended_at,
  }
}

function rosterEntry(row: RosterRow): MobileRosterEntry {
  return {
    studentId: row.student_id,
    fullName: row.full_name,
    status: row.status,
    markedAt: row.marked_at,
    lateReason: row.late_reason,
    absenceInformed: row.absence_informed ?? null,
  }
}

const classColumns = 'id, name, subject, level, schedule_day, schedule_time, duration_minutes, recurrence_rule, recurrence_end_date, can_manage_sessions, can_operate_today_session'
const sessionColumns = 'id, class_id, session_date, notes, started_at, ended_at'

function rosterRows(supabase: Client, sessionId: string) {
  return collectByKey<RosterRow>('getMobileSession roster', async after => {
    let query = supabase.rpc('get_session_roster', { p_session_id: sessionId }, { count: 'exact' })
      .select('student_id, full_name, status, marked_at, late_reason, absence_informed')
      .order('student_id').limit(1000)
    if (after) query = query.gt('student_id', after)
    const { data, error, count } = await query
    return { data: Array.isArray(data) ? data : null, error, count }
  }, row => row.student_id)
}

export const getMobileClasses = cache(async (): Promise<MobileClass[]> => {
  const supabase = await createClient()
  const rows = await collectById<ClassRow>('getMobileClasses', async after => {
    let query = supabase.rpc('get_my_classes', {}, { count: 'exact' })
      .select(classColumns).order('id').limit(1000)
    if (after) query = query.gt('id', after)
    const { data, error, count } = await query
    return { data: Array.isArray(data) ? data : null, error, count }
  })
  return rows.map(mobileClass).sort((a, b) => a.name.localeCompare(b.name))
})

export async function getMobileClassInfo(classId: string): Promise<MobileClass | null> {
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('get_my_classes').select(classColumns).eq('id', classId)
  if (error) throw new Error(`getMobileClassInfo: ${error.message}`)
  if (!Array.isArray(data)) throw new Error('getMobileClassInfo: expected rows')
  const row = data.find(row => row.id === classId)
  return row ? mobileClass(row) : null
}

export async function getMobileClass(classId: string): Promise<{ classInfo: MobileClass; sessions: MobileSession[] } | null> {
  const supabase = await createClient()
  const [cls, { data: sessions, error: sessionError }] = await Promise.all([
    getMobileClassInfo(classId),
    supabase
      .from('sessions')
      .select(sessionColumns)
      .eq('class_id', classId)
      .order('session_date', { ascending: false })
      .limit(24),
  ])
  if (sessionError) throw new Error(`getMobileClass sessions: ${sessionError.message}`)
  if (!cls) return null
  return {
    classInfo: cls,
    sessions: (sessions ?? []).map(mobileSession),
  }
}

export async function getMobileSession(sessionId: string): Promise<{ session: MobileSession; classInfo: MobileClass; roster: MobileRosterEntry[] } | null> {
  const supabase = await createClient()
  const [sessionResult, [classResult, rosterResult]] = await Promise.all([
    supabase.from('sessions')
      .select(sessionColumns)
      .eq('id', sessionId)
      .maybeSingle<SessionRow>(),
    Promise.allSettled([
      getMobileClasses(),
      rosterRows(supabase, sessionId),
    ]),
  ])
  const { data: session, error } = sessionResult
  if (error) throw new Error(`getMobileSession: ${error.message}`)
  // The independently guarded roster RPC rejects missing or invisible sessions.
  if (!session) return null
  if (classResult.status === 'rejected') throw classResult.reason
  if (rosterResult.status === 'rejected') throw rosterResult.reason
  const cls = classResult.value.find(row => row.id === session.class_id)
  if (!cls) return null
  return {
    session: mobileSession(session),
    classInfo: cls,
    roster: rosterResult.value.map(rosterEntry).sort((a, b) => a.fullName.localeCompare(b.fullName)),
  }
}

export async function getMobileEnrollmentData(classId: string) {
  const supabase = await createClient()
  const [students, enrollments] = await Promise.all([
    getAllStudents(),
    collectByKey<{ student_id: string }>('getMobileEnrollmentData enrollments', after => {
      let query = supabase.from('enrollments').select('student_id', { count: 'exact' })
        .eq('class_id', classId).eq('is_active', true)
        .order('student_id').limit(1000)
      if (after) query = query.gt('student_id', after)
      return query
    }, row => row.student_id),
  ])
  return { students, enrolledIds: enrollments.map(row => row.student_id) }
}

export type KioskObservation = { id: string; markedAt: string | null }

export type KioskEntry = MobileRosterEntry & {
  sessions: (KioskObservation & { className: string; closed: boolean })[]
}

const rank = { late: 3, present: 2, absent: 1 }

function validTimestamp(value: unknown) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

function validKioskMark(row: Partial<RosterRow> | null): row is RosterRow {
  return typeof row?.student_id === 'string' && !!row.student_id.trim()
    && typeof row.full_name === 'string' && !!row.full_name.trim()
    && (row.status === null ? row.marked_at === null
      : typeof row.status === 'string' && Object.hasOwn(rank, row.status) && validTimestamp(row.marked_at))
    && (row.late_reason === null || typeof row.late_reason === 'string')
    && (row.absence_informed === null || typeof row.absence_informed === 'boolean')
}

export async function getMobileSignInEntries(): Promise<KioskEntry[]> {
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('get_kiosk_roster')
  if (error) throw new Error(`getMobileSignInEntries: ${error.message}`)
  if (!Array.isArray(data)) throw new Error('getMobileSignInEntries: invalid board')

  const merged = new Map<string, KioskEntry>()
  let lastSession = ''
  for (const group of data) {
    if (typeof group?.session_id !== 'string' || !group.session_id.trim() || group.session_id <= lastSession
      || typeof group.class_name !== 'string' || !group.class_name.trim()
      || (group.ended_at !== null && !validTimestamp(group.ended_at)) || !Array.isArray(group.roster)) {
      throw new Error('getMobileSignInEntries: invalid session')
    }
    lastSession = group.session_id
    let lastStudent = ''
    for (const row of group.roster) {
      if (!validKioskMark(row)) throw new Error('getMobileSignInEntries: invalid mark')
      if (row.student_id === lastStudent) throw new Error('getMobileSignInEntries: duplicate class mark')
      if (row.student_id < lastStudent) throw new Error('getMobileSignInEntries: invalid roster order')
      lastStudent = row.student_id
      const session = {
        id: group.session_id, className: group.class_name, closed: group.ended_at !== null, markedAt: row.marked_at,
      }
      const entry = merged.get(row.student_id)
      if (!entry) {
        merged.set(row.student_id, { ...rosterEntry(row), sessions: [session] })
        continue
      }
      if (entry.fullName !== row.full_name) throw new Error('getMobileSignInEntries: invalid student name')
      entry.sessions.push(session)
      if (row.status && (!entry.status || rank[row.status] > rank[entry.status])) entry.status = row.status
      if (row.marked_at && (!entry.markedAt || row.marked_at > entry.markedAt)) entry.markedAt = row.marked_at
      if (row.late_reason) entry.lateReason = row.late_reason
      entry.absenceInformed ??= row.absence_informed
    }
  }
  return [...merged.values()].sort((a, b) => a.fullName.localeCompare(b.fullName))
}
