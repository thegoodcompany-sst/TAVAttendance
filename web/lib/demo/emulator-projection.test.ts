import { describe, expect, it } from 'vitest'
import { createDemoClient } from './emulator'
import { buildDemoTables } from './seed'

function setup() {
  return createDemoClient({
    now: () => 0,
    tables: {
      classes: [{ id: 'c1', is_study_space: false }, { id: 'c2', is_study_space: true }],
      sessions: [
        { id: 's1', class_id: 'c1', session_date: '2026-10-19' },
        { id: 's2', class_id: 'c2', session_date: '2026-10-19' },
        { id: 's3', class_id: 'c1', session_date: '2026-10-26' },
      ],
      students: [{ id: 'a', is_active: true }, { id: 'b', is_active: false }],
      enrollments: [
        { id: 'e1', class_id: 'c1', student_id: 'a', is_active: true },
        { id: 'e2', class_id: 'c1', student_id: 'b', is_active: false },
      ],
      attendance_records: [
        { id: 'r1', session_id: 's1', student_id: 'a', status: 'present' },
        { id: 'r2', session_id: 's1', student_id: 'b', status: 'late' },
        { id: 'r3', session_id: 's2', student_id: 'a', status: 'present' },
      ],
    },
  })
}

describe('demo relational projections', () => {
  it('counts filtered aliases independently, retaining sessions with no matching records', async () => {
    const result = await setup().from('sessions')
      .select('id,class:classes!inner(enrollments(count)),present:attendance_records(count),late:attendance_records(count),absent:attendance_records(count)')
      .eq('class.is_study_space', false)
      .eq('class.enrollments.is_active', true)
      .eq('present.status', 'present').eq('late.status', 'late').eq('absent.status', 'absent')
    expect(result.error).toBeNull()
    expect(result.data).toEqual([
      { id: 's1', class: { enrollments: [{ count: 1 }] }, present: [{ count: 1 }], late: [{ count: 1 }], absent: [{ count: 0 }] },
      { id: 's3', class: { enrollments: [{ count: 1 }] }, present: [{ count: 0 }], late: [{ count: 0 }], absent: [{ count: 0 }] },
    ])
  })

  it('applies empty inner embeds without exposing student or class columns', async () => {
    const result = await setup().from('attendance_records')
      .select('id,status,student:students!inner(),session:sessions!inner(id,class:classes!inner())')
      .eq('student.is_active', true).eq('session.class.is_study_space', false)
    expect(result.data).toEqual([{ id: 'r1', status: 'present', session: { id: 's1' } }])
  })

  it('counts only students who pass nested filters, including absences in the denominator', async () => {
    const client = setup()
    const inserted = await client.from('attendance_records')
      .insert({ id: 'r4', session_id: 's3', student_id: 'a', status: 'absent' })
    expect(inserted.error).toBeNull()
    const result = await client.from('sessions')
      .select('id,class:classes!inner(),total:attendance_records(count,student:students!inner()),attended:attendance_records(count,student:students!inner())')
      .eq('class.is_study_space', false)
      .eq('total.student.is_active', true).eq('attended.student.is_active', true)
      .in('attended.status', ['present', 'late'])
    expect(result.data).toEqual([
      { id: 's1', total: [{ count: 1 }], attended: [{ count: 1 }] },
      { id: 's3', total: [{ count: 1 }], attended: [{ count: 0 }] },
    ])
  })

  it('rebuilds both directions after writes and keeps clients isolated', async () => {
    const client = setup()
    const other = setup()
    const query = client.from('sessions').select('id,class:classes(id),attendance_records(id)').eq('id', 's1').single()
    const before = (await query).data
    expect(before).toEqual({ id: 's1', class: { id: 'c1' }, attendance_records: [{ id: 'r1' }, { id: 'r2' }] })
    expect((await client.from('classes').delete().eq('id', 'c1')).error).toBeNull()
    expect((await client.from('attendance_records').delete().eq('id', 'r1')).error).toBeNull()
    expect((await query).data).toEqual({ id: 's1', class: null, attendance_records: [{ id: 'r2' }] })
    expect((await other.from('sessions').select('id,class:classes(id),attendance_records(id)').eq('id', 's1').single()).data).toEqual(before)
  })

  it('charges repeated parent lookups for their original position, including missing parents', async () => {
    const client = createDemoClient({ now: () => 0, tables: {
      classes: Array.from({ length: 200 }, (_, i) => ({ id: `c${i}` })),
      sessions: Array.from({ length: 500 }, (_, i) => ({ id: `s${i}`, class_id: i % 2 ? 'c199' : 'missing' })),
    } })
    expect((await client.from('sessions').select('id,classes(id)')).data).toHaveLength(500)
    const exceeded = await client.from('sessions').select('id,classes(id),again:classes(id)')
    expect(exceeded.data).toBeNull()
    expect(exceeded.error?.message).toContain('Demo query expansion limit exceeded')
  })

  it('counts expanded inputs against the row budget even for an aggregate', async () => {
    const client = createDemoClient({ now: () => 0, tables: {
      classes: [{ id: 'c1' }],
      sessions: Array.from({ length: 100 }, (_, i) => ({ id: `s${i}`, class_id: 'c1' })),
      enrollments: Array.from({ length: 100 }, (_, i) => ({ id: `e${i}`, class_id: 'c1' })),
    } })
    const result = await client.from('sessions').select('id,classes(enrollments(count))')
    expect(result.data).toBeNull()
    expect(result.error?.message).toContain('Demo query expansion limit exceeded')
  })

  it('detaches read RPC results without copying unrelated tables', async () => {
    const tables = buildDemoTables(Date.UTC(2026, 9, 19))
    const client = createDemoClient({ now: () => 0, tables })
    Object.defineProperty(tables, 'unused', { enumerable: true, get: () => { throw new Error('unrelated read') } })
    const student = tables.students[0]
    const result = await client.rpc('export_student_personal_data', { p_student_id: student.id })
    expect(result.error).toBeNull()
    expect(result.data.student).toEqual(student)
    expect(result.data.student).not.toBe(student)
    expect(result.data.enrollments[0]).not.toBe(tables.enrollments[0])
    expect((await client.rpc('toString')).error).toBeTruthy()
  })

  it('excludes internal and unclassified sessions from family exports and reports', async () => {
    const rows = ['regular', 'internal', 'unknown'].map(id => ({
      id, student_id: 'child', class_id: id, session_id: id,
    }))
    const client = createDemoClient({ now: () => 0, tables: {
      students: [{ id: 'child' }],
      classes: [{ id: 'regular', is_study_space: false }, { id: 'internal', is_study_space: true }],
      sessions: rows.slice(0, 2), enrollments: rows, dismissals: rows, attendance_records: rows,
    } })
    const { data } = await client.rpc('export_student_personal_data', { p_student_id: 'child' })
    expect(data).toMatchObject({ enrollments: [rows[0]], attendance: [rows[0]], dismissals: [rows[0]] })
    const report = await client.rpc('class_punctuality', { p_class_id: 'internal' })
    expect(report.error).toBeTruthy()
  })
})
