import { beforeEach, describe, expect, it, vi } from 'vitest'
import { revalidatePath } from 'next/cache'
import { createDemoClient, type DemoDatabase } from '@/lib/demo/emulator'

const { rpc, requireAdmin } = vi.hoisted(() => ({ rpc: vi.fn(), requireAdmin: vi.fn() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/admin', () => ({ requireAdmin }))
vi.mock('@/lib/storage-cleanup', () => ({}))
vi.mock('@/lib/supabase/admin', () => ({}))
import { bulkImportStudents, createStudent, withdrawConsent, type StudentInput } from '../app/actions/students'

const student = {
  id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  full_name: 'Example Student',
  date_of_birth: null,
  school: null,
  year_of_study: null,
  notes: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  requireAdmin.mockResolvedValue({ error: null, supabase: { rpc } })
  rpc.mockResolvedValue({ data: student, error: null })
})

describe('student action input boundary', () => {
  it('refreshes both staff directories after a confirmed new student', async () => {
    expect(await createStudent({ fullName: student.full_name }, true)).toEqual({ error: null })
    expect(revalidatePath).toHaveBeenCalledWith('/students')
    expect(revalidatePath).toHaveBeenCalledWith('/mobile/students')
  })

  it('rejects truthy non-boolean consent without writing', async () => {
    const consent = 'false' as unknown as boolean
    expect((await createStudent({ fullName: 'Example Student' }, consent)).error).toMatch(/consent/)
    expect((await bulkImportStudents([{ fullName: 'Example Student' }], consent)).error).toMatch(/consent/)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('rejects malformed single-student input without throwing', async () => {
    for (const input of [null, { fullName: 42 }, { fullName: 'Example Student', notes: [] }]) {
      expect((await createStudent(input as unknown as StudentInput, true)).error).toMatch(/text/)
    }
    expect(rpc).not.toHaveBeenCalled()
  })

  it('reports malformed rows after successful rows without losing the import result', async () => {
    rpc.mockResolvedValueOnce({ data: [student], error: null })
    const rows = [{ fullName: 'Example Student' }, null, { fullName: 'Another Student', school: 42 }]
    expect(await bulkImportStudents(rows as unknown as StudentInput[], true)).toEqual({
      error: null,
      created: 1,
      skipped: [
        { row: 2, reason: 'Student fields must be text', action: 'correct' },
        { row: 3, reason: 'Student fields must be text', action: 'correct' },
      ],
    })
    expect(rpc).toHaveBeenCalledTimes(1)
  })

  it('requires admin authorization before any import', async () => {
    requireAdmin.mockResolvedValue({ error: 'Only admins can perform this action.' })
    expect((await bulkImportStudents([{ fullName: 'Example Student' }], true)).error).toMatch(/admins/)
    expect(rpc).not.toHaveBeenCalled()
  })
})

describe('student write confirmations', () => {
  it('compares the returned student with normalized inputs', async () => {
    rpc.mockResolvedValueOnce({
      data: { ...student, date_of_birth: '2010-04-12', school: 'Example', year_of_study: 'P4' },
      error: null,
    })
    expect(await createStudent({
      fullName: ' Example Student ', dateOfBirth: ' 2010-04-12 ',
      school: ' Example ', yearOfStudy: ' P4 ', notes: ' ',
    }, true)).toEqual({ error: null })
  })

  it.each([
    null,
    [student],
    { ...student, id: 'invalid' },
    { ...student, full_name: 'Different Student' },
    { ...student, school: 'Different School' },
    { ...student, date_of_birth: '2010-04-12' },
    { ...student, year_of_study: 'P4' },
    { ...student, notes: 'Unexpected notes' },
  ].map(data => ({ data })))('does not confirm a missing or mismatched student row %#', async ({ data }) => {
    rpc.mockResolvedValueOnce({ data, error: null })
    expect((await createStudent({ fullName: student.full_name }, true)).error).toMatch(/check the student list before retrying/i)
  })

  it('counts only distinct confirmed rows and continues after uncertain outcomes', async () => {
    rpc.mockResolvedValueOnce({ data: [
      student, null, { ...student, full_name: 'Wrong' }, student,
      { ...student, id: 'bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee' },
    ], error: null })
    const rows = Array.from({ length: 5 }, () => ({ fullName: student.full_name }))
    expect(await bulkImportStudents(rows, true)).toEqual({
      error: null,
      created: 2,
      skipped: [2, 3, 4].map(row => ({ row, action: 'verify', reason: expect.stringMatching(/check the student list before retrying/i) })),
    })
    expect(rpc).toHaveBeenCalledTimes(1)
  })

  it('accepts a scalar consent record ID for withdrawal', async () => {
    rpc.mockResolvedValueOnce({ data: 'cccccccc-bbbb-cccc-dddd-eeeeeeeeeeee', error: null })
    expect(await withdrawConsent(student.id, 'photos')).toEqual({ error: null })
    expect(rpc).toHaveBeenCalledWith('record_admin_consent', expect.objectContaining({
      p_student_id: student.id, p_consent_type: 'photos', p_status: 'withdrawn',
    }))
  })

  it('asks staff to check consent history when the withdrawal is uncertain', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: 'invalid', error: null })
      .mockResolvedValueOnce({ data: student, error: null })
      .mockResolvedValueOnce({ status: 0, error: { message: 'fetch failed' } })
      .mockRejectedValueOnce(new Error('connection interrupted'))
    for (let i = 0; i < 5; i++) {
      expect((await withdrawConsent(student.id, 'photos')).error).toMatch(/check the consent history before retrying/i)
    }
    expect(rpc).toHaveBeenCalledTimes(5)
  })

  it('preserves explicit database rejections', async () => {
    rpc.mockResolvedValue({ status: 403, data: null, error: { message: 'not authorized' } })
    expect(await createStudent({ fullName: student.full_name }, true)).toEqual({ error: 'not authorized' })
    expect(await withdrawConsent(student.id, 'photos')).toEqual({ error: 'not authorized' })
  })
})

describe('batched CSV imports', () => {
  const row = { fullName: student.full_name }
  const success = (n: number) => ({ ...student, id: `aaaaaaaa-bbbb-cccc-dddd-${String(n).padStart(12, '0')}` })

  it('imports 500 rows in five bounded calls, retaining distinct receipts across batches', async () => {
    let id = 0
    rpc.mockImplementation((_name, { p_rows }) => ({
      data: p_rows.map(() => success(id++)), error: null,
    }))
    expect(await bulkImportStudents(Array(500).fill(row), true))
      .toEqual({ error: null, created: 500, skipped: [] })
    expect(rpc).toHaveBeenCalledTimes(5)
    for (const [name, args] of rpc.mock.calls) {
      expect(name).toBe('import_students_with_consent')
      expect(args.p_rows).toHaveLength(100)
      expect(args.p_rows[0]).toEqual({
        full_name: student.full_name, school: null, year_of_study: null, notes: null, date_of_birth: null,
      })
    }
    expect((await bulkImportStudents(Array(501).fill(row), true)).error).toMatch(/limited/)
    expect(rpc).toHaveBeenCalledTimes(5)
  })

  it('does not replay a lost response or count a truncated response as partial success', async () => {
    rpc.mockRejectedValueOnce(new Error('unreachable'))
      .mockResolvedValueOnce({ data: [success(0)], error: null })
      .mockResolvedValueOnce({ data: [success(1)], error: null })
    const result = await bulkImportStudents(Array(201).fill(row), true)
    expect(rpc).toHaveBeenCalledTimes(3)
    expect(result.created).toBe(1)
    expect(result.skipped).toHaveLength(200)
    expect(result.skipped.every(issue => issue.action === 'verify')).toBe(true)
    expect(result.skipped[199]).toEqual({ row: 200, action: 'verify', reason: expect.stringMatching(/check the student list/i) })
    expect(revalidatePath).toHaveBeenCalledWith('/students')
    expect(revalidatePath).toHaveBeenCalledWith('/mobile/students')
  })

  it('only offers to correct explicit rejections and input errors', async () => {
    rpc.mockResolvedValueOnce({ data: [
      success(1), { error: 'invalid_date' }, { error: 'unknown' }, { ...success(2), full_name: 'Mismatch', error: 'rejected' },
    ], error: null })
    const result = await bulkImportStudents([row, { fullName: '' }, row, row, row], true)
    expect(result.skipped.map(({ row, action }) => [row, action])).toEqual([
      [2, 'correct'], [3, 'correct'], [4, 'verify'], [5, 'verify'],
    ])
  })

  it('preserves file order across rejected rows, input errors and ambiguous receipts', async () => {
    rpc.mockResolvedValueOnce({ data: [
      { error: 'rejected' }, student, { error: 'invalid_input' }, { error: 'invalid_date' },
    ], error: null })
    const result = await bulkImportStudents([row, { fullName: '' }, row, row, row, { ...row, notes: 'S0000000A' }], true)
    expect(result.created).toBe(1)
    expect(result.skipped.map(s => s.row)).toEqual([1, 2, 4, 5, 6])
    expect(result.skipped.every(issue => issue.action === 'correct')).toBe(true)
    expect(result.skipped.map(s => s.reason).join(' ')).not.toContain('S0000000A')
  })

  it('rejects impossible and future dates before creating either individual or imported records', async () => {
    for (const dateOfBirth of ['0000-01-01', '2025-02-29', '2022-13-31', '2021-02-30', '31/12/2013', '2999-01-01']) {
      const input = { ...row, dateOfBirth }
      expect((await createStudent(input, true)).error).toContain('date of birth')
      expect((await bulkImportStudents([input], true)).skipped[0].reason).toContain('date of birth')
    }
    expect(rpc).not.toHaveBeenCalled()
  })

  it('pairs each accepted demo student with one consent record', async () => {
    const db: DemoDatabase = { tables: {}, now: Date.now }
    requireAdmin.mockResolvedValueOnce({ error: null, supabase: createDemoClient(db) })
    const result = await bulkImportStudents([{ ...row, dateOfBirth: '2012-02-29' }, { fullName: 'Second' }], true)
    expect(result.created).toBe(2)
    expect(db.tables.consent_records.map(c => c.student_id)).toEqual(db.tables.students.map(s => s.id))
  })
})
