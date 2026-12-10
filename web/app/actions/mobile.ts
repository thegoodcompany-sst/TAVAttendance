'use server'

import { revalidatePath } from 'next/cache'
import { requireAdmin, requireStaff } from '@/lib/admin'
import { NRIC_RE } from '@/lib/privacy'
import type { KioskObservation } from '@/lib/mobile-queries'
import { attendanceConflict, dismissalConflict, type AttendanceStatus } from '@/lib/status'

type Result = { error: string | null }

const dayCodes: Record<string, string> = { Monday: 'MO', Tuesday: 'TU', Wednesday: 'WE', Thursday: 'TH', Friday: 'FR', Saturday: 'SA', Sunday: 'SU' }

function refreshMobile(...paths: string[]) {
  revalidatePath('/mobile', 'layout')
  for (const path of paths) revalidatePath(path)
}

function refreshAttendance(sessionIds: string[]) {
  refreshMobile('/mobile/sign-in', ...sessionIds.map(id => `/mobile/sessions/${id}`))
}

function attendanceFailure(error: { code?: string; details?: string | null } | null): Result {
  if (error?.code === 'TA003' || (error?.code === '23514' && error.details === 'TA003')) {
    return { error: dismissalConflict }
  }
  if (error?.code === 'TA002') return { error: attendanceConflict }
  if (error?.code === 'TA001') return { error: 'Cannot change attendance for an ended session.' }
  return { error: 'Could not confirm attendance. Reload to check the register.' }
}

function validMark(status: AttendanceStatus, informed: boolean | null) {
  return (status === 'present' || status === 'late' || status === 'absent')
    && (informed === null || typeof informed === 'boolean')
}

export async function saveClass(input: {
  id?: string
  name: string
  subject: string
  level: string
  scheduleDay: string
  scheduleTime: string
  durationMinutes: number
}): Promise<Result & { classId?: string }> {
  const { error: authError, supabase } = await requireAdmin()
  if (authError) return { error: authError }
  if (input?.id !== undefined && (typeof input.id !== 'string' || !input.id.trim())) {
    return { error: 'Choose a class to edit.' }
  }
  if (![input?.name, input?.subject, input?.level, input?.scheduleDay, input?.scheduleTime].every(value => typeof value === 'string')) {
    return { error: 'Check the class details.' }
  }
  const name = input.name.trim()
  if (!name) return { error: 'Class name is required.' }
  if (input.scheduleDay && !Object.hasOwn(dayCodes, input.scheduleDay)) return { error: 'Choose a valid class day.' }
  if (!Number.isInteger(input.durationMinutes) || input.durationMinutes < 1) return { error: 'Choose a valid duration.' }
  const payload = {
    name,
    subject: input.subject.trim() || null,
    level: input.level.trim() || null,
    schedule_day: input.scheduleDay || null,
    schedule_time: input.scheduleTime || null,
    duration_minutes: input.durationMinutes,
    recurrence_rule: input.scheduleDay ? `FREQ=WEEKLY;BYDAY=${dayCodes[input.scheduleDay]}` : null,
  }
  const classes = supabase.from('classes')
  const write = input.id
    ? classes.update(payload).eq('id', input.id).eq('is_active', true)
    : classes.insert(payload)
  const { data, error } = await write.select('id').single()
  if (error || !data?.id || (input.id && data.id !== input.id)) {
    return { error: 'Could not confirm the change. Reload the class list before trying again.' }
  }
  refreshMobile('/mobile/classes', `/mobile/classes/${data.id}`)
  return { error: null, classId: data.id }
}

export async function deactivateClass(classId: string): Promise<Result> {
  const { error: authError, supabase } = await requireAdmin()
  if (authError) return { error: authError }
  const { data, error } = await supabase.from('classes').update({ is_active: false })
    .eq('id', classId).eq('is_active', true).select('id').single()
  if (error || data?.id !== classId) return { error: 'Could not confirm deactivation. Reload the class list.' }
  refreshMobile('/mobile/classes')
  return { error: null }
}

export async function setClassEnrollment(classId: string, studentId: string, enrolled: boolean): Promise<Result> {
  const { error: authError, supabase } = await requireAdmin()
  if (authError) return { error: authError }
  if (typeof enrolled !== 'boolean') return { error: 'Choose a valid enrolment.' }
  const enrollments = supabase.from('enrollments')
  const write = enrolled
    ? enrollments.upsert({
        class_id: classId,
        student_id: studentId,
        is_active: true,
        // REL-1: a re-enrolment starts a new enrollment window; leaving the old
        // enrolled_at would backdate the student through the attendance gap.
        enrolled_at: new Date().toISOString(),
        unenrolled_at: null,
      }, { onConflict: 'student_id,class_id' })
    : enrollments.update({
        is_active: false,
        unenrolled_at: new Date().toISOString(),
      }).eq('class_id', classId).eq('student_id', studentId).eq('is_active', true)
  const { data, error } = await write.select('is_active').single()
  if (error || data?.is_active !== enrolled) return { error: 'Could not confirm enrolment. Reload the class list.' }
  refreshMobile(`/mobile/classes/${classId}`, `/mobile/classes/${classId}/students`)
  return { error: null }
}

export async function startTodayClass(classId: string): Promise<Result & { sessionId?: string }> {
  const { error: authError, supabase } = await requireStaff()
  if (authError) return { error: authError }
  const { data: session, error } = await supabase
    .rpc('get_or_create_today_session', { p_class_id: classId })
  if (error || !session?.id) return { error: 'Could not prepare today’s class. Reload to check its status.' }
  const { data: started, error: updateError } = await supabase.rpc('set_session_lifecycle', {
    p_session_id: session.id,
    p_action: 'start',
  })
  refreshMobile(`/mobile/classes/${classId}`, `/mobile/sessions/${session.id}`)
  if (updateError || started?.id !== session.id || !started.started_at || started.ended_at) {
    return { error: 'Could not confirm the class started. Reload to check its status.' }
  }
  return { error: null, sessionId: session.id }
}

export async function endClass(sessionId: string): Promise<Result> {
  const { error: authError, supabase } = await requireStaff()
  if (authError) return { error: authError }
  const { data, error } = await supabase.rpc('set_session_lifecycle', {
    p_session_id: sessionId,
    p_action: 'end',
  })
  refreshAttendance([sessionId])
  if (error || data?.id !== sessionId || !data.ended_at) {
    return { error: 'Could not confirm the class ended. Reload to check its status.' }
  }
  return { error: null }
}

export async function markAttendance(
  sessionId: string,
  studentId: string,
  status: Exclude<AttendanceStatus, null>,
  observedMarkedAt: string | null,
  absenceInformed: boolean | null = null,
): Promise<Result> {
  const { error: authError, supabase, user } = await requireStaff()
  if (authError) return { error: authError }
  if (!validMark(status, absenceInformed)) return { error: 'Choose a valid attendance mark.' }
  if (observedMarkedAt !== null && !validObservation(observedMarkedAt)) return { error: attendanceConflict }

  const values = {
    status,
    absence_informed: status === 'absent' ? absenceInformed : null,
    marked_by: user!.id,
    marked_at: new Date().toISOString(),
    client_mutation_id: crypto.randomUUID(),
  }
  const table = supabase.from('attendance_records')
  const write = observedMarkedAt === null
    ? table.upsert({ ...values, session_id: sessionId, student_id: studentId },
        { onConflict: 'session_id,student_id', ignoreDuplicates: true })
    : table.update(values).eq('session_id', sessionId).eq('student_id', studentId).eq('marked_at', observedMarkedAt)
  const { data, error } = await write.select('id')
  refreshAttendance([sessionId])
  if (error) return attendanceFailure(error)
  return data?.length === 1 && data[0].id ? { error: null } : { error: attendanceConflict }
}

function validObservation(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

export async function clearAttendance(sessionId: string, studentId: string, observedMarkedAt: string | null): Promise<Result> {
  const { error: authError, supabase } = await requireStaff()
  if (authError) return { error: authError }
  if (!validObservation(observedMarkedAt)) return { error: attendanceConflict }
  const { data, error } = await supabase.rpc('apply_attendance_clear', {
    p_session_id: sessionId,
    p_student_id: studentId,
    p_client_mutation_id: crypto.randomUUID(),
    p_check_observed: true,
    p_observed_marked_at: observedMarkedAt,
  })
  refreshAttendance([sessionId])
  if (error) return attendanceFailure(error)
  return { error: data === true ? null : attendanceConflict }
}

export async function markRemainingAbsent(sessionId: string, studentIds: string[]): Promise<Result> {
  const { error: authError, supabase, user } = await requireStaff()
  if (authError) return { error: authError }
  if (!Array.isArray(studentIds) || studentIds.some(id => typeof id !== 'string' || !id.trim())) {
    return { error: 'Check the students on this register.' }
  }
  if (studentIds.length === 0) return { error: null }
  const now = new Date().toISOString()
  // Another register may have saved an arrival or notice since this roster loaded.
  const { error } = await supabase.from('attendance_records').upsert(
    [...new Set(studentIds)].map(studentId => ({
      session_id: sessionId,
      student_id: studentId,
      status: 'absent',
      absence_informed: false,
      marked_by: user!.id,
      marked_at: now,
      client_mutation_id: crypto.randomUUID(),
    })),
    { onConflict: 'session_id,student_id', ignoreDuplicates: true }
  )
  refreshAttendance([sessionId])
  return error ? attendanceFailure(error) : { error: null }
}

export async function updateStudent(studentId: string, input: { fullName: string; school: string; yearOfStudy: string; notes: string }): Promise<Result> {
  const { error: authError, supabase } = await requireAdmin()
  if (authError) return { error: authError }
  if (![input?.fullName, input?.school, input?.yearOfStudy, input?.notes].every(value => typeof value === 'string')) {
    return { error: 'Student fields must be text.' }
  }
  const fullName = input.fullName.trim()
  if (!fullName) return { error: 'Student name is required.' }
  if (NRIC_RE.test(input.notes)) return { error: 'Notes must not contain an NRIC/FIN.' }
  const { data, error } = await supabase.from('students').update({
    full_name: fullName,
    school: input.school.trim() || null,
    year_of_study: input.yearOfStudy.trim() || null,
    notes: input.notes.trim() || null,
  }).eq('id', studentId).eq('is_active', true).select('id').single()
  if (error || data?.id !== studentId) return { error: 'Could not save this student. Reload the student list.' }
  refreshMobile('/mobile/students', `/mobile/students/${studentId}`)
  return { error: null }
}

export async function deactivateStudent(studentId: string): Promise<Result> {
  const { error: authError, supabase } = await requireAdmin()
  if (authError) return { error: authError }
  const { data, error } = await supabase.from('students').update({ is_active: false })
    .eq('id', studentId).eq('is_active', true).select('id').single()
  if (error || data?.id !== studentId) return { error: 'Could not confirm deactivation. Reload the student list.' }
  refreshMobile('/mobile/students')
  return { error: null }
}

const VALID_GRADES = new Set(['AL1','AL2','AL3','AL4','AL5','AL6','AL7','AL8','A1','A2','B3','B4','C5','C6','D7','E8','F9'])
export async function saveStudentResult(studentId: string, subject: 'Math' | 'English', grade: string): Promise<Result> {
  const { error: authError, supabase, user } = await requireStaff()
  if (authError) return { error: authError }
  if (subject !== 'Math' && subject !== 'English') return { error: 'Choose a valid subject.' }
  if (!VALID_GRADES.has(grade)) return { error: 'Choose a valid grade.' }
  const { data, error } = await supabase.from('student_results').upsert({
    student_id: studentId,
    subject,
    grade,
    updated_by: user!.id,
  }, { onConflict: 'student_id,subject' }).select('grade').single()
  if (error || data?.grade !== grade) return { error: 'Could not confirm the grade. Reload to check it.' }
  refreshMobile(`/mobile/students/${studentId}`)
  return { error: null }
}

export async function deleteStudentResult(studentId: string, subject: 'Math' | 'English'): Promise<Result> {
  const { error: authError, supabase } = await requireStaff()
  if (authError) return { error: authError }
  if (subject !== 'Math' && subject !== 'English') return { error: 'Choose a valid subject.' }
  const { data, error } = await supabase.from('student_results').delete()
    .eq('student_id', studentId).eq('subject', subject).select('subject').single()
  if (error || data?.subject !== subject) return { error: 'Could not confirm grade removal. Reload to check it.' }
  refreshMobile(`/mobile/students/${studentId}`)
  return { error: null }
}

export async function prepareSignInBoard(): Promise<Result> {
  const { error: authError, supabase } = await requireAdmin()
  if (authError) return { error: authError }
  try {
    const { data, error } = await supabase.rpc('prepare_kiosk_classes')
    if (error || !Array.isArray(data) || data.some(id => typeof id !== 'string' || !id)) {
      return { error: 'Could not prepare today’s classes. Try again.' }
    }
    return { error: null }
  } finally {
    refreshMobile('/mobile/sign-in', '/mobile/classes')
  }
}

export async function saveKioskAttendance(
  studentId: string,
  sessions: KioskObservation[],
  action: 'sign_in' | 'clear' | NonNullable<AttendanceStatus>,
  informed: boolean | null = null,
): Promise<Result> {
  const { error: authError, supabase } = await requireAdmin()
  if (authError) return { error: authError }
  if ((action !== 'sign_in' && action !== 'clear' && !validMark(action, informed))
    || (action !== 'absent' && informed !== null)) {
    return { error: 'Choose a valid attendance mark.' }
  }
  if (typeof studentId !== 'string' || !studentId.trim() || !Array.isArray(sessions)
    || !sessions.length || sessions.length > 100 || sessions.some(session =>
      typeof session?.id !== 'string' || !session.id.trim()
      || (session.markedAt !== null && !validObservation(session.markedAt))
    )) return { error: attendanceConflict }

  const ids = new Set(sessions.map(session => session.id))
  if (ids.size !== sessions.length) return { error: attendanceConflict }
  try {
    const { data, error } = await supabase.rpc('apply_kiosk_attendance', {
      p_student_id: studentId,
      p_sessions: sessions.map(({ id, markedAt }) => ({
        session_id: id, observed_marked_at: markedAt, client_mutation_id: crypto.randomUUID(),
      })),
      p_action: action,
      p_absence_informed: informed,
    })
    if (error || !Array.isArray(data) || data.length !== ids.size) return attendanceFailure(error)
    const confirmed = new Set<string>()
    for (const row of data) {
      const expected = action === 'sign_in'
        ? row?.status === 'present' || row?.status === 'late'
        : row?.status === (action === 'clear' ? null : action)
      if (!expected || !ids.has(row.session_id)
        || (action === 'clear' ? row.marked_at !== null : !validObservation(row.marked_at))
        || row.absence_informed !== informed) return attendanceFailure(null)
      confirmed.add(row.session_id)
    }
    return confirmed.size === ids.size ? { error: null } : attendanceFailure(null)
  } finally {
    refreshAttendance([...ids])
  }
}
