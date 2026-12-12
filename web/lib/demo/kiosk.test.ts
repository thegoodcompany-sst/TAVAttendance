import { describe, expect, it } from 'vitest'
import { DEMO_USER_ID } from './constants'
import { createDemoClient, type DemoDatabase } from './emulator'
import { applyJournal, decodeJournal, emptyJournal, encodeJournal, recordChange } from './journal'
import { buildDemoTables, demoId, DEMO_KIND, type DemoTables } from './seed'

const now = Date.parse('2026-10-18T16:05:00Z')
const date = '2026-10-19'
const iso = new Date(now).toISOString()
const target = (session_id: string, observed_marked_at: string | null = null) =>
  ({ session_id, observed_marked_at, client_mutation_id: crypto.randomUUID() })

function fixture(count = 2): DemoTables {
  const ids = Array.from({ length: count }, (_, i) => String(i + 1))
  return {
    classes: ids.map(id => ({ id, name: id, is_active: true, is_study_space: false, schedule_time: '00:05' })),
    sessions: ids.map(id => ({ id, class_id: id, session_date: date, started_at: null, ended_at: null })),
    students: [{ id: 'a', full_name: 'A', is_active: true }],
    enrollments: ids.map(id => ({ id, student_id: 'a', class_id: id, enrolled_at: iso, is_active: true })),
    attendance_records: [],
  }
}

function setup(tables = fixture(), encoded = '') {
  const journal = decodeJournal(encoded)
  const db: DemoDatabase = {
    now: () => now, tables: applyJournal(tables, journal), journal,
    onChange: change => recordChange(journal, change),
  }
  const client = createDemoClient(db)
  const save = (p_sessions: unknown, p_action = 'sign_in', p_absence_informed: unknown = null, p_student_id = 'a') =>
    client.rpc('apply_kiosk_attendance', { p_sessions, p_action, p_absence_informed, p_student_id })
  const board = () => client.rpc('get_kiosk_roster')
  return { db, journal, save, client, board }
}

describe('demo kiosk roster', () => {
  it('groups eligible students on the Singapore date, including ended sessions and same-day withdrawals', async () => {
    const tables = fixture(5)
    tables.sessions[1].ended_at = iso
    tables.sessions[2].session_date = '2026-10-18'
    tables.classes[3].is_active = false
    tables.classes[4].is_study_space = true
    tables.students.unshift({ id: 'b', full_name: 'Aardvark', is_active: true })
    tables.enrollments.push({ ...tables.enrollments[0], id: 'b', student_id: 'b' })
    Object.assign(tables.enrollments[1], { is_active: false, unenrolled_at: iso })
    tables.attendance_records.push({
      id: 'mark', session_id: '2', student_id: 'a', status: 'absent', marked_at: iso, notes: 'Private', absence_informed: true,
    })
    tables.sessions.reverse()
    const { board, db, client } = setup(tables)
    const empty = { status: null, marked_at: null, late_reason: null, absence_informed: null }
    expect((await board()).data).toEqual([
      { session_id: '1', class_name: '1', ended_at: null, roster: [
        { student_id: 'a', full_name: 'A', ...empty },
        { student_id: 'b', full_name: 'Aardvark', ...empty },
      ] },
      { session_id: '2', class_name: '2', ended_at: iso, roster: [{
        student_id: 'a', full_name: 'A', status: 'absent', marked_at: iso, late_reason: null, absence_informed: true,
      }] },
    ])
    db.tables.enrollments[1].unenrolled_at = '2026-10-18T15:59:59Z'
    expect((await client.rpc('get_session_roster', { p_session_id: '2' })).data).toEqual([])
    expect((await board()).data[1]).toMatchObject({ session_id: '2', roster: [] })
    expect((await setup(fixture(0)).board()).data).toEqual([])
  })
})

describe('demo kiosk mutations', () => {
  it('uses a strict start or Singapore minute threshold per session, with one server clock', async () => {
    const { save, db } = setup(fixture(4))
    db.tables.sessions[0].started_at = iso
    db.tables.sessions[1].started_at = new Date(now - 1).toISOString()
    db.tables.classes[1].schedule_time = null
    db.tables.classes[2].schedule_time = '00:05:59'
    db.tables.classes[3].schedule_time = '00:06:00'
    db.now = () => now + 1
    expect((await save([target('3'), target('1'), target('4'), target('2')])).data).toMatchObject([
      { session_id: '1', status: 'late' }, { session_id: '2', status: 'late' },
      { session_id: '3', status: 'late' }, { session_id: '4', status: 'present' },
    ])
    expect(db.tables.attendance_records.every(r => r.marked_by === DEMO_USER_ID)).toBe(true)
  })

  it('returns the saved version and reason for each class, including retries', async () => {
    const { save } = setup()
    const batch = [{ ...target('1'), late_reason: ' Bus ' }, target('2')]
    const expected = ['Bus', null].map((late_reason, i) => ({
      session_id: String(i + 1), status: 'late', marked_at: iso, late_reason, absence_informed: null,
    }))
    expect((await save(batch, 'late')).data).toEqual(expected)
    expect((await save(batch, 'late')).data).toEqual(expected)
    const next = new Date(now + 1).toISOString()
    expect((await save([target('1', iso)], 'late')).data).toEqual([{ ...expected[0], marked_at: next }])
    expect((await save([{ ...target('1', next), late_reason: ' ' }], 'late')).data)
      .toMatchObject([{ late_reason: null }])
  })

  it('rejects malformed or sensitive late reasons without saving earlier classes', async () => {
    const { save, journal } = setup()
    for (const late_reason of [123, 'A'.repeat(1001), 'S0000000A']) {
      expect((await save([target('1'), { ...target('2'), late_reason }], 'late')).error).toBeTruthy()
    }
    expect((await save([{ ...target('1'), late_reason: 'Bus' }], 'present')).error?.code).toBe('22023')
    expect(journal).toEqual(emptyJournal())
  })

  it('corrects informed absences, preserves notes, and refuses to sign an arrival in again', async () => {
    const { save, db } = setup()
    expect((await save([target('1')], 'absent', true)).error).toBeNull()
    const row = () => db.tables.attendance_records[0]
    expect(row()).toMatchObject({ status: 'absent', absence_informed: true })
    row().notes = 'Keep'
    db.tables.sessions[0].started_at = iso
    expect((await save([target('1', iso)])).data).toMatchObject([{ session_id: '1', status: 'present' }])
    expect(row()).toMatchObject({ notes: 'Keep', absence_informed: null })
    expect((await save([target('1', String(row().marked_at))])).error?.code).toBe('TA002')
    expect((await save([target('1', iso)], 'clear')).error?.code).toBe('TA002')
  })

  it.each(['ended', 'stale', 'withdrawn', 'future', 'inactive', 'study space'])('rolls back every mark and receipt if the last target is %s', async reason => {
    const { db, save, journal } = setup()
    if (reason === 'ended') db.tables.sessions[1].ended_at = iso
    if (reason === 'withdrawn') db.tables.enrollments[1].unenrolled_at = '2026-10-18T15:59:59Z'
    if (reason === 'future') db.tables.enrollments[1].enrolled_at = '2026-10-19T16:00:00Z'
    if (reason === 'inactive') db.tables.classes[1].is_active = false
    if (reason === 'study space') db.tables.classes[1].is_study_space = true
    const result = await save([target('1'), target('2', reason === 'stale' ? iso : null)])
    expect(result.error?.code).toBe(reason === 'ended' ? 'TA001' : reason === 'stale' ? 'TA002' : '23514')
    expect(db.tables.attendance_records).toEqual([])
    expect(db.tables.attendance_mutation_receipts).toBeUndefined()
    expect(journal).toEqual(emptyJournal())
  })

  it('rejects malformed, ambiguous or oversized batches and accepts 100 distinct sessions', async () => {
    const { save, journal } = setup(fixture(100))
    const first = target('1')
    const all = Array.from({ length: 100 }, (_, i) => target(String(i + 1)))
    for (const batch of [
      [], null, [...all, target('101')], [first, target('1')], [first, { ...first, session_id: '2' }],
      [first, { session_id: '2', client_mutation_id: crypto.randomUUID() }], [target('1', 'invalid')],
      [{ ...first, client_mutation_id: ' ' }], [{ ...first, client_mutation_id: '__proto__' }],
    ]) expect((await save(batch)).error?.code).toBe('22023')
    expect((await save([first], 'unknown')).error?.code).toBe('22023')
    expect((await save([first], 'absent', 'false')).error?.code).toBe('22023')
    expect((await save([first], 'late', false)).error?.code).toBe('22023')
    expect(journal).toEqual(emptyJournal())
    expect((await save(all)).data).toHaveLength(100)
  })

  it('checks every timestamp at full precision before clearing a group', async () => {
    const { db, save, journal } = setup()
    const seen = '2026-10-18T16:05:00.071203+00:00'
    db.tables.attendance_records = ['1', '2'].map(id => ({
      id, student_id: 'a', session_id: id, status: 'late', late_reason: 'Bus', marked_at: seen,
    }))
    const first = target('1', seen)
    const second = target('2', seen)
    const failed = await save([first, { ...second, observed_marked_at: '2026-10-18T16:05:00.071204+00:00' }], 'clear')
    expect(failed.error?.code).toBe('TA002')
    expect(db.tables.attendance_records).toHaveLength(2)
    expect(journal).toEqual(emptyJournal())
    expect((await save([first, second], 'clear')).data).toEqual(['1', '2'].map(session_id => ({
      session_id, status: null, marked_at: null, absence_informed: null, late_reason: null,
    })))
    expect(db.tables.attendance_records).toHaveLength(0)
  })

  it('persists mark and clear receipts across demo requests and never replays over a newer mark', async () => {
    const fresh = (encoded = '') => setup(buildDemoTables(now), encoded)
    const student = demoId(DEMO_KIND.student, 1)
    const session = demoId(DEMO_KIND.session, 100)
    const mark = target(session)
    const first = fresh()
    expect((await first.save([mark], 'late', null, student)).error).toBeNull()
    const second = fresh(encodeJournal(first.journal))
    expect((await second.board()).data[0].roster[0]).toMatchObject({ student_id: student, status: 'late', marked_at: iso })
    const clear = target(session, iso)
    expect((await second.save([clear], 'clear', null, student)).data).toMatchObject([{ session_id: session, status: null }])
    const third = fresh(encodeJournal(second.journal))
    expect((await third.save([mark], 'late', null, student)).data).toMatchObject([{ session_id: session, status: null }])
    expect((await third.save([target(session)], 'present', null, student)).error).toBeNull()
    const last = fresh(encodeJournal(third.journal))
    const before = encodeJournal(last.journal)
    expect((await last.save([clear], 'clear', null, student)).data).toMatchObject([{ session_id: session, status: 'present' }])
    expect((await last.save([mark], 'present', null, demoId(DEMO_KIND.student, 2))).error?.code).toBe('23505')
    expect(encodeJournal(last.journal)).toBe(before)
  })
})
