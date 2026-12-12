import { giveAward } from '@/app/actions/awards'
import { pairNfcChip, revokeNfcChip } from '@/app/actions/nfc'
import { updateSessionNote } from '@/app/actions/sessions'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { revalidatePath } from 'next/cache'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEMO_USER_ID } from '@/lib/demo/constants'
import { createDemoClient, type DemoDatabase } from '@/lib/demo/emulator'
import {
  clearAttendance, deactivateClass, deactivateStudent, deleteStudentResult,
  endClass, markAttendance, markRemainingAbsent, prepareSignInBoard, saveClass,
  saveStudentResult, setClassEnrollment, saveKioskAttendance, startTodayClass, updateStudent,
} from './mobile'

const createClient = vi.hoisted(() => vi.fn())
vi.mock('server-only', () => ({}))
vi.mock('@/lib/supabase/server', async original => ({
  ...await original<typeof import('@/lib/supabase/server')>(),
  createClient,
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

const today = '2026-10-19'
const now = '2026-10-19T19:00:00+08:00'

function fixture(role = 'admin') {
  const tuition = { is_active: true, is_study_space: false }
  const db: DemoDatabase = {
    now: Date.now,
    tables: {
      profiles: [{ id: DEMO_USER_ID, role }],
      classes: [
        { id: 'first', ...tuition, schedule_time: '19:00' },
        { id: 'second', ...tuition, schedule_time: '18:59:00' },
      ],
      sessions: [
        { id: 'one', class_id: 'first', session_date: today, ended_at: null },
        { id: 'two', class_id: 'second', session_date: today, ended_at: null },
      ],
      attendance_records: [],
    },
  }
  const client = createDemoClient(db)
  createClient.mockResolvedValue(client)
  return { db, client }
}

function nextMutation(client: ReturnType<typeof createDemoClient>) {
  const viewerRead = client.rpc
  return vi.spyOn(client, 'rpc').mockImplementationOnce(viewerRead)
}

function postgrest(respond: (request: Request) => Response | Promise<Response>, role = 'admin') {
  const sdk = createSupabaseClient('https://fixture.invalid', 'fixture', {
    accessToken: async () => 'fixture',
    global: { fetch: async (input, init) => {
      const request = new Request(input, init)
      if (new URL(request.url).pathname.endsWith('/rpc/get_web_viewer')) {
        return Response.json({ id: DEMO_USER_ID, role, full_name: 'Staff', superadmin: false, enabled_flags: ['session_notes'] })
      }
      return respond(request)
    } },
  })
  createClient.mockResolvedValue({
    auth: { getUser: async () => ({ data: { user: { id: DEMO_USER_ID } }, error: null }) },
    from: sdk.from.bind(sdk),
    rpc: sdk.rpc.bind(sdk),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(now))
})

afterEach(() => { vi.useRealTimers() })

describe('staff authorization outside a render', () => {
  it('reads the viewer while verifying the session and waits for both on the same client before writing', async () => {
    const { client, db } = fixture('tutor')
    db.tables.feature_flags = [{ id: 'notes', key: 'session_notes', enabled: true }]
    const rpc = vi.spyOn(client, 'rpc')
    const getUser = client.auth.getUser
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    vi.spyOn(client.auth, 'getUser').mockImplementationOnce(async () => {
      await pending
      return getUser()
    })
    const action = updateSessionNote('one', 'Note')
    await new Promise(resolve => setImmediate(resolve))
    expect(client.auth.getUser).toHaveBeenCalledOnce()
    expect(rpc).toHaveBeenCalledExactlyOnceWith('get_web_viewer')
    release()
    expect(await action).toEqual({ error: null })
    expect(createClient).toHaveBeenCalledOnce()
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(['get_web_viewer', 'update_session_note'])
  })

  it.each(['parent', 'arrival_station', 'unknown'])('denies %s even with the note feature enabled', async role => {
    const { client, db } = fixture(role)
    db.tables.feature_flags = [{ id: 'notes', key: 'session_notes', enabled: true }]
    const rpc = vi.spyOn(client, 'rpc')
    expect((await updateSessionNote('one', 'Note')).error).toMatch(/Only staff/)
    expect(rpc).toHaveBeenCalledExactlyOnceWith('get_web_viewer')
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it('uses the current viewer flags once per award or chip action', async () => {
    const { client, db } = fixture()
    const rpc = vi.spyOn(client, 'rpc')
    const from = vi.spyOn(client, 'from')
    const award = () => giveAward('student', 'punctuality', '2026-10')
    const pair = () => pairNfcChip('student', '1234abcd')
    expect((await award()).error).toMatch(/not enabled/)
    expect((await pair()).error).toMatch(/disabled/)
    expect((await revokeNfcChip('student')).error).toMatch(/disabled/)
    expect(from).not.toHaveBeenCalled()
    expect(rpc.mock.calls).toEqual(Array(3).fill(['get_web_viewer']))

    db.tables.feature_flags = ['awards', 'nfc_sign_in'].map(key => ({ id: key, key, enabled: true }))
    vi.clearAllMocks()
    expect(await award()).toEqual({ error: null })
    expect(db.tables.awards[0].awarded_by).toBe(DEMO_USER_ID)
    expect((await pair()).error).toBeNull()
    expect(await revokeNfcChip('student')).toEqual({ error: null })
    expect(createClient).toHaveBeenCalledTimes(3)
    expect(rpc.mock.calls.map(([name]) => name)).toEqual([
      'get_web_viewer', 'get_web_viewer', 'pair_nfc_chip', 'get_web_viewer', 'revoke_nfc_chip_for_student',
    ])
  })
})

describe('mobile class and student edits', () => {
  const details = { name: 'Math', subject: 'Math', level: '', scheduleDay: 'Monday', scheduleTime: '19:00', durationMinutes: 90 }
  const student = { fullName: 'Name', school: '', yearOfStudy: '', notes: '' }

  it('creates an active class, then refuses a stale edit after deactivation', async () => {
    const { db } = fixture()
    const { classId } = await saveClass(details)
    expect(classId).toBeTruthy()
    expect(db.tables.classes.at(-1)).toMatchObject({ is_active: true, recurrence_rule: 'FREQ=WEEKLY;BYDAY=MO' })
    expect(await deactivateClass(classId!)).toEqual({ error: null })
    expect((await saveClass({ ...details, id: classId, name: 'New' })).error).toBeTruthy()
    expect(db.tables.classes.at(-1)).toMatchObject({ name: 'Math', is_active: false })
  })

  it('does not overwrite the original withdrawal date on a repeated request', async () => {
    const { db } = fixture()
    expect(await setClassEnrollment('first', 'student', true)).toEqual({ error: null })
    expect(await setClassEnrollment('first', 'student', false)).toEqual({ error: null })
    vi.setSystemTime(new Date(Date.now() + 1000))
    expect((await setClassEnrollment('first', 'student', false)).error).toBeTruthy()
    expect(db.tables.enrollments[0].unenrolled_at).toBe(new Date(now).toISOString())
    expect(await setClassEnrollment('first', 'student', true)).toEqual({ error: null })
    expect(db.tables.enrollments).toMatchObject([{ is_active: true, unenrolled_at: null }])
  })

  it('requires a matching row before confirming an edit or removal', async () => {
    fixture()
    for (const result of [
      await saveClass({ ...details, id: 'missing' }), await deactivateClass('missing'),
      await updateStudent('missing', student), await deactivateStudent('missing'),
      await setClassEnrollment('first', 'missing', false), await deleteStudentResult('missing', 'Math'),
    ]) {
      expect(result.error).toBeTruthy()
      expect(result.error).not.toContain('JSON object requested')
    }
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it('keeps class and student changes admin-only while letting staff set and remove grades', async () => {
    const { db } = fixture('tutor')
    expect((await saveClass(details)).error).toBeTruthy()
    expect((await setClassEnrollment('first', 'student', true)).error).toBeTruthy()
    expect((await updateStudent('student', student)).error).toBeTruthy()
    expect(await saveStudentResult('student', 'Math', 'AL1')).toEqual({ error: null })
    expect(db.tables.student_results).toMatchObject([{ updated_by: DEMO_USER_ID, grade: 'AL1' }])
    expect(await deleteStudentResult('student', 'Math')).toEqual({ error: null })
    expect(db.tables.student_results).toEqual([])
  })

  it('confirms an active class update with one filtered PATCH and no follow-up read', async () => {
    const writes: Request[] = []
    postgrest(request => {
      writes.push(request)
      return Response.json({ id: 'first' })
    })
    expect(await saveClass({ ...details, id: 'first' })).toEqual({ error: null, classId: 'first' })
    expect(writes).toHaveLength(1)
    expect(writes[0].method).toBe('PATCH')
    expect(Object.fromEntries(new URL(writes[0].url).searchParams)).toMatchObject({
      id: 'eq.first', is_active: 'eq.true', select: 'id',
    })
    expect(await writes[0].json()).not.toHaveProperty('is_active')
  })
})

describe('register write confirmations', () => {
  it('rejects invalid marks and non-boolean absence notices without writing', async () => {
    const { db } = fixture()
    expect((await markAttendance('one', 'student', 'unknown' as 'absent', null)).error).toBeTruthy()
    expect((await saveKioskAttendance('student', [{ id: 'one', markedAt: null }], 'absent', 'false' as unknown as boolean)).error).toBeTruthy()
    expect(db.tables.attendance_records).toEqual([])
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it('checks the lifecycle reply and refreshes even after a partial start', async () => {
    const { client } = fixture('tutor')
    expect(await startTodayClass('first')).toEqual({ error: null, sessionId: 'one' })
    expect(await endClass('one')).toEqual({ error: null })
    vi.clearAllMocks()
    nextMutation(client)
      .mockResolvedValueOnce({ data: { id: 'two' }, error: null })
      .mockResolvedValueOnce({ data: null, error: null })
    expect((await startTodayClass('second')).error).toBeTruthy()
    expect(revalidatePath).toHaveBeenCalledWith('/mobile/sessions/two')
  })

  it('does not expose query details on failed writes, and preserves the ended-session hint', async () => {
    postgrest(request => Response.json({
      code: request.url.endsWith('/apply_attendance_clear') ? 'TA001' : '42501', message: 'private details',
    }, { status: 403 }))
    for (const result of [
      await markAttendance('one', 'student', 'late', null), await markRemainingAbsent('one', ['student']),
      await startTodayClass('first'), await endClass('one'), await deactivateClass('first'),
      await saveStudentResult('student', 'Math', 'B3'), await deleteStudentResult('student', 'Math'),
    ]) {
      expect(result.error).toBeTruthy()
      expect(result.error).not.toContain('private details')
    }
    expect((await clearAttendance('one', 'student', now)).error).toContain('ended session')
    expect(revalidatePath).toHaveBeenCalledWith('/mobile/sessions/one')
  })

  it('keeps session notes gated and checks the database length limit before writing', async () => {
    const { client, db } = fixture('tutor')
    const rpc = vi.spyOn(client, 'rpc')
    expect((await updateSessionNote('one', 'Note')).error).toBeTruthy()
    db.tables.feature_flags = [{ id: 'notes', key: 'session_notes', enabled: true }]
    expect((await updateSessionNote('one', 'a'.repeat(4001))).error).toBeTruthy()
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(['get_web_viewer', 'get_web_viewer'])
    expect(await updateSessionNote('one', ' Note ')).toEqual({ error: null })
    expect(db.tables.sessions[0].notes).toBe('Note')
    expect(await updateSessionNote('one', '  ')).toEqual({ error: null })
    expect(db.tables.sessions[0].notes).toBeNull()
  })

  it('keeps the note draft if the RPC fails to confirm the same session and text', async () => {
    for (const receipt of [null, { id: 'one' }, { id: 'other', notes: 'New' }, { id: 'one', notes: 'Old' }]) {
      postgrest(() => Response.json(receipt))
      expect((await updateSessionNote('one', 'New')).error).toContain('confirm')
    }
    expect(revalidatePath).not.toHaveBeenCalled()
  })
})

describe('mark remaining absent', () => {
  it('guides tutors to undo a dismissal while keeping unrelated check details private', async () => {
    for (const details of ['TA003', 'internal validation detail']) {
      postgrest(() => Response.json({ code: '23514', details, message: 'private details' }, { status: 400 }), 'tutor')
      const result = await clearAttendance('one', 'student', now)
      expect(result.error).not.toMatch(/private|internal/)
      expect(result.error?.includes('Undo the dismissal')).toBe(details === 'TA003')
    }
  })

  it('prevents clearing or marking a dismissed child absent in a demo register', async () => {
    const { db } = fixture('tutor')
    expect(await markAttendance('one', 'student', 'present', null)).toEqual({ error: null })
    db.tables.dismissals = [{ id: 'event', student_id: 'student', session_id: 'one', dismissed_at: now }]
    const markedAt = String(db.tables.attendance_records[0].marked_at)
    expect((await clearAttendance('one', 'student', markedAt)).error).toContain('Undo the dismissal')
    expect((await markAttendance('one', 'student', 'absent', markedAt)).error).toContain('Undo the dismissal')
    expect(db.tables.attendance_records[0].status).toBe('present')
    expect(await markAttendance('one', 'student', 'late', markedAt)).toEqual({ error: null })
  })

  it('sends one conflict-safe insert to PostgREST even for duplicate student IDs', async () => {
    const requests: Request[] = []
    postgrest(request => {
      requests.push(request)
      return new Response(null, { status: 201 })
    }, 'tutor')
    expect(await markRemainingAbsent('one', ['student', 'student'])).toEqual({ error: null })
    expect(requests).toHaveLength(1)
    const [request] = requests
    expect(request.method).toBe('POST')
    expect(new URL(request.url).searchParams.get('on_conflict')).toBe('session_id,student_id')
    expect(request.headers.get('Prefer')).toContain('resolution=ignore-duplicates')
    expect(await request.json()).toMatchObject([{ student_id: 'student', status: 'absent' }])
  })

  it('rejects stale individual corrections, inserts and clears without losing another tutor’s mark', async () => {
    const { db } = fixture('tutor')
    const records = () => db.tables.attendance_records
    const first = new Date(now).toISOString()
    expect(await markAttendance('one', 'student', 'late', null)).toEqual({ error: null })
    expect((await markAttendance('one', 'student', 'absent', null, false)).error).toMatch(/changed/)
    expect(records()[0].status).toBe('late')
    records()[0].notes = 'Previous note'
    vi.setSystemTime(Date.parse(now) + 1000)
    expect(await markAttendance('one', 'student', 'present', first)).toEqual({ error: null })
    expect((await markAttendance('one', 'student', 'absent', first, true)).error).toMatch(/changed/)
    expect((await clearAttendance('one', 'student', first)).error).toMatch(/changed/)
    expect(records()[0]).toMatchObject({ status: 'present', notes: 'Previous note', absence_informed: null })
    const latest = new Date().toISOString()
    expect(await clearAttendance('one', 'student', latest)).toEqual({ error: null })
    expect((await markAttendance('one', 'student', 'late', latest)).error).toMatch(/changed/)
    expect(records()).toHaveLength(0)
  })

  it('passes through the exact server timestamp including microseconds when correcting and clearing', async () => {
    const seen = '2026-10-19T11:03:01.061743+00:00'
    const requests: Request[] = []
    postgrest(request => {
      requests.push(request)
      return Response.json(request.method === 'PATCH' ? [] : false)
    })
    expect((await markAttendance('one', 'student', 'present', seen)).error).toMatch(/changed/)
    expect((await clearAttendance('one', 'student', seen)).error).toMatch(/changed/)
    expect(requests[0].method).toBe('PATCH')
    expect(new URL(requests[0].url).searchParams.get('marked_at')).toBe('eq.' + seen)
    expect(new URL(requests[1].url).pathname).toMatch(/rpc\/apply_attendance_clear$/)
    expect(await requests[1].json()).toMatchObject({
      p_student_id: 'student', p_session_id: 'one', p_check_observed: true, p_observed_marked_at: seen,
    })
  })

  it('preserves arrivals and informed absences saved since the tutor loaded the roster', async () => {
    const { db, client } = fixture('tutor')
    const unmarked = ['on-time', 'late', 'informed', 'remaining', 'remaining']
    await markAttendance('one', 'on-time', 'present', null)
    await markAttendance('one', 'late', 'late', null)
    await markAttendance('one', 'informed', 'absent', null, true)
    const saved = structuredClone(db.tables.attendance_records)
    expect(saved).toHaveLength(3)

    vi.clearAllMocks()
    const from = vi.spyOn(client, 'from')
    expect(await markRemainingAbsent('one', unmarked)).toEqual({ error: null })
    expect(from).toHaveBeenCalledExactlyOnceWith('attendance_records')
    expect(db.tables.attendance_records).toEqual([
      ...saved,
      expect.objectContaining({
        student_id: 'remaining', session_id: 'one', status: 'absent',
        absence_informed: false, marked_by: DEMO_USER_ID,
      }),
    ])
    expect(revalidatePath).toHaveBeenCalledWith('/mobile/sign-in')
    expect(revalidatePath).toHaveBeenCalledWith('/mobile/sessions/one')
  })
})

describe('kiosk attendance', () => {
  it.each([[], ['a', 'b']].map(classes => ({ classes })))('prepares the entire schedule with one request ($classes)', async ({ classes }) => {
    const calls: string[] = []
    postgrest(request => {
      calls.push(new URL(request.url).pathname)
      return Response.json(classes)
    })
    expect(await prepareSignInBoard()).toEqual({ error: null })
    expect(calls).toEqual(['/rest/v1/rpc/prepare_kiosk_classes'])
    expect(revalidatePath).toHaveBeenCalledWith('/mobile/sign-in')
  })

  it('does not let a tutor open the centre-wide board', async () => {
    const { client } = fixture('tutor')
    const rpc = vi.spyOn(client, 'rpc')
    expect((await prepareSignInBoard()).error).toBeTruthy()
    expect(rpc).toHaveBeenCalledExactlyOnceWith('get_web_viewer')
  })

  it('prepares eligible classes only once in the demo', async () => {
    const { db } = fixture()
    db.tables.sessions = []
    Object.assign(db.tables.classes[0], { schedule_day: 'thursday', recurrence_rule: 'FREQ=WEEKLY;byday=TH, mo' })
    Object.assign(db.tables.classes[1], { schedule_day: 'monday', recurrence_rule: 'FREQ=WEEKLY;BYDAY=TH' })
    db.tables.classes.push({ id: 'internal', is_study_space: true, is_active: true })
    expect((await prepareSignInBoard()).error).toBeNull()
    expect(db.tables.sessions).toMatchObject([{ class_id: 'first', session_date: today }])
    db.tables.feature_flags = [{ id: 'test_mode', key: 'test_mode', enabled: true }]
    expect((await prepareSignInBoard()).error).toBeNull()
    expect(db.tables.sessions.map(s => s.class_id).sort()).toEqual(['first', 'second'])
  })

  const board = [{ id: 'one', markedAt: null }, { id: 'two', markedAt: null }]

  function kiosk() {
    const { db, client } = fixture()
    db.tables.students = [{ id: 'student', full_name: 'Student', is_active: true }]
    db.tables.enrollments = db.tables.classes.map(cls => ({
      id: cls.id, class_id: cls.id, student_id: 'student', enrolled_at: now, unenrolled_at: null, is_active: true,
    }))
    return { db, client }
  }

  it.each([['one'], ['one', 'one'], ['two', 'other']])('requires confirmation for each session, received %s %s', async (...ids) => {
    postgrest(() => Response.json(ids.map(session_id => ({
      session_id, status: 'present', marked_at: now, absence_informed: null,
    }))))
    expect((await saveKioskAttendance('student', board, 'sign_in')).error).toBeTruthy()
    expect(revalidatePath).toHaveBeenCalledWith('/mobile/sessions/two')
  })

  it('requires admin access before changing kiosk sessions', async () => {
    const { client } = fixture('tutor')
    const from = vi.spyOn(client, 'from')
    const rpc = vi.spyOn(client, 'rpc')
    for (const action of ['sign_in', 'late', 'clear'] as const) {
      expect((await saveKioskAttendance('student', board, action)).error).toBeTruthy()
    }
    expect(from).not.toHaveBeenCalled()
    expect(rpc.mock.calls).toEqual(Array(3).fill(['get_web_viewer']))
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it('requires the actual mark and the requested absence decision in each receipt', async () => {
    for (const invalid of [{ marked_at: null }, { marked_at: 'invalid' }, { absence_informed: false }]) {
      postgrest(() => Response.json(board.map(({ id }, index) => ({
        session_id: id, status: 'absent', marked_at: now, absence_informed: true, ...(index && invalid),
      }))))
      expect((await saveKioskAttendance('student', board, 'absent', true)).error).toBeTruthy()
    }
  })

  it('requires staff to undo a dismissal before clearing or marking absent in any class', async () => {
    const { db } = kiosk()
    db.tables.dismissals = [{ id: 'event', student_id: 'student', session_id: 'two', dismissed_at: now }]
    for (const action of ['clear', 'absent'] as const) {
      const result = await saveKioskAttendance('student', board, action)
      expect(result.error).toContain('Undo the dismissal')
    }
    expect(db.tables.attendance_records).toEqual([])
  })

  it('sends one transaction for all classes and preserves per-session observations down to microseconds', async () => {
    const seen: Request[] = []
    postgrest(request => {
      seen.push(request)
      return Response.json([
        { session_id: 'two', status: 'present', marked_at: now, absence_informed: null },
        { session_id: 'one', status: 'late', marked_at: now, absence_informed: null },
      ])
    })
    const version = '2026-10-19T11:00:00.123456Z'
    expect(await saveKioskAttendance('student', [board[0], { id: 'two', markedAt: version }], 'sign_in'))
      .toEqual({ error: null })
    expect(seen).toHaveLength(1)
    expect(new URL(seen[0].url).pathname).toBe('/rest/v1/rpc/apply_kiosk_attendance')
    const payload = await seen[0].json()
    expect(payload).toMatchObject({
      p_student_id: 'student', p_action: 'sign_in', p_absence_informed: null,
      p_sessions: [
        { session_id: 'one', observed_marked_at: null },
        { session_id: 'two', observed_marked_at: version },
      ],
    })
    const ids = payload.p_sessions.map((entry: { client_mutation_id: string }) => entry.client_mutation_id)
    expect(new Set(ids).size).toBe(2)
    expect(ids.every((id: string) => /^[a-f\d-]{36}$/.test(id))).toBe(true)
    for (const { id } of board) expect(revalidatePath).toHaveBeenCalledWith(`/mobile/sessions/${id}`)
  })

  it('signs in according to each Singapore schedule and blocks a stale group clear', async () => {
    const { db } = kiosk()
    expect(await saveKioskAttendance('student', board, 'sign_in')).toEqual({ error: null })
    expect(db.tables.attendance_records).toMatchObject([
      { session_id: 'one', status: 'present', absence_informed: null },
      { session_id: 'two', status: 'late', absence_informed: null },
    ])
    const observed = db.tables.attendance_records.map(row => {
      if (typeof row.session_id !== 'string' || typeof row.marked_at !== 'string') throw new Error('Missing mark')
      return { id: row.session_id, markedAt: row.marked_at }
    })
    expect((await saveKioskAttendance('student', [observed[0], board[1]], 'clear')).error).toContain('changed elsewhere')
    expect(db.tables.attendance_records).toHaveLength(2)
    expect(await saveKioskAttendance('student', observed, 'clear')).toEqual({ error: null })
    expect(db.tables.attendance_records).toEqual([])
  })

  it.each(['missing', 'ended', 'yesterday', 'inactive', 'study space'])('blocks a partial sign-in when one session is %s', async reason => {
    const { db } = kiosk()
    if (reason === 'missing') db.tables.sessions.pop()
    if (reason === 'ended') db.tables.sessions[1].ended_at = now
    if (reason === 'yesterday') db.tables.sessions[1].session_date = '2026-10-18'
    if (reason === 'inactive') db.tables.classes[1].is_active = false
    if (reason === 'study space') db.tables.classes[1].is_study_space = true
    expect((await saveKioskAttendance('student', board, 'sign_in')).error).toBeTruthy()
    expect(db.tables.attendance_records).toHaveLength(0)
    expect(revalidatePath).toHaveBeenCalledWith('/mobile/sign-in')
  })

  it('refuses empty, duplicate, oversized and malformed targets without making a change', async () => {
    const { client } = kiosk()
    const rpc = vi.spyOn(client, 'rpc')
    const large = Array.from({ length: 101 }, (_, i) => ({ id: String(i), markedAt: null }))
    for (const targets of [[], large, [board[0], board[0]], [{ id: 'one', markedAt: 'bad' }]]) {
      expect((await saveKioskAttendance('student', targets, 'clear')).error).toBeTruthy()
    }
    expect((await saveKioskAttendance('student', board, 'sign_in', true)).error).toBeTruthy()
    expect(rpc.mock.calls).toEqual(Array(5).fill(['get_web_viewer']))
  })

  it('refreshes every register even if the transaction response is lost', async () => {
    const { client } = kiosk()
    nextMutation(client).mockRejectedValueOnce(new Error('transport'))
    await expect(saveKioskAttendance('student', board, 'clear')).rejects.toThrow('transport')
    expect(revalidatePath).toHaveBeenCalledWith('/mobile/sign-in')
    expect(revalidatePath).toHaveBeenCalledWith('/mobile/sessions/two')
  })

  it('refreshes the board on failure without leaking database details', async () => {
    const { db, client } = fixture()
    db.tables.sessions = []
    nextMutation(client).mockResolvedValueOnce({ error: { message: 'private details' } })
    const { error } = await prepareSignInBoard()
    expect(error).toBeTruthy()
    expect(error).not.toContain('private details')
    expect(db.tables.sessions).toEqual([])
    expect(revalidatePath).toHaveBeenCalledWith('/mobile/sign-in')
    expect(revalidatePath).toHaveBeenCalledWith('/mobile/classes')
  })
})
