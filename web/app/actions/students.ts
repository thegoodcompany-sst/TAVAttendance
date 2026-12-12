'use server'

import { revalidatePath } from 'next/cache'
import { requireAdmin } from '@/lib/admin'
import { BULK_IMPORT_MAX_ROWS, IMPORT_LIMIT_MESSAGE } from '@/lib/csv'
import { NRIC_RE } from '@/lib/privacy'
import { isBirthDate, todayInTz } from '@/lib/date'
import {
  acknowledgeStudentStorageCleanup,
  removeStudentPrivateFiles,
} from '@/lib/storage-cleanup'
import { createAdminClient } from '@/lib/supabase/admin'

export type StudentInput = {
  fullName: string
  dateOfBirth?: string | null
  school?: string | null
  yearOfStudy?: string | null
  notes?: string | null
}

function refreshStudentLists() {
  revalidatePath('/students')
  revalidatePath('/mobile/students')
}

function isStudentInput(value: unknown): value is StudentInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const input = value as Record<string, unknown>
  return typeof input.fullName === 'string'
    && ['dateOfBirth', 'school', 'yearOfStudy', 'notes'].every(key =>
      input[key] == null || typeof input[key] === 'string')
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CREATE_UNCONFIRMED = 'Could not confirm creation. Check the student list before retrying.'
const WITHDRAWAL_UNCONFIRMED = 'Could not confirm withdrawal. Check the consent history before retrying.'

type StudentFields = ReturnType<typeof studentFields>

function studentFields(input: StudentInput) {
  return {
    full_name: input.fullName.trim(),
    date_of_birth: input.dateOfBirth?.trim() || null,
    school: input.school?.trim() || null,
    year_of_study: input.yearOfStudy?.trim() || null,
    notes: input.notes?.trim() || null,
  }
}

function confirmedStudentId(receipt: unknown, expected: StudentFields): string | null {
  if (!receipt || typeof receipt !== 'object') return null
  const row = receipt as Record<string, unknown>
  if (typeof row.id !== 'string' || !UUID_RE.test(row.id)) return null
  if (Object.entries(expected).some(([key, value]) => row[key] !== value)) return null
  return row.id.toLowerCase()
}

const INVALID_BIRTH_DATE = 'Use a valid date of birth in YYYY-MM-DD format, no later than today.'

export async function createStudent(
  input: StudentInput,
  consentAttested: boolean
): Promise<{ error: string | null }> {
  const { error: authErr, supabase } = await requireAdmin()
  if (authErr) return { error: authErr }

  if (!isStudentInput(input)) return { error: 'Student fields must be text.' }

  const fullName = input.fullName.trim()
  if (!fullName) return { error: 'Student name is required.' }

  if (consentAttested !== true) {
    return { error: 'Parent/guardian consent must be attested before creating a student.' }
  }

  if (input.notes && NRIC_RE.test(input.notes)) {
    return { error: 'Notes appear to contain an NRIC/FIN. Do not store national identifiers (PDPA).' }
  }

  const fields = studentFields(input)
  if (fields.date_of_birth && !isBirthDate(fields.date_of_birth, todayInTz())) {
    return { error: INVALID_BIRTH_DATE }
  }
  try {
    const { data, error, status } = await supabase.rpc('create_student_with_consent', {
      p_full_name: fields.full_name,
      p_date_of_birth: fields.date_of_birth,
      p_school: fields.school,
      p_year_of_study: fields.year_of_study,
      p_notes: fields.notes,
      p_source_note: 'Admin attestation on create',
    })
    if (status === 0 || status >= 500) return { error: CREATE_UNCONFIRMED }
    if (error) return { error: error.message || CREATE_UNCONFIRMED }
    if (!confirmedStudentId(data, fields)) return { error: CREATE_UNCONFIRMED }
  } catch {
    return { error: CREATE_UNCONFIRMED }
  }

  refreshStudentLists()
  return { error: null }
}

type ImportIssue = { row: number; reason: string; action: 'correct' | 'verify' }

export type BulkImportResult = {
  error: string | null
  created: number
  skipped: ImportIssue[]
}

const IMPORT_BATCH_SIZE = 100

async function importBatch(
  supabase: Awaited<ReturnType<typeof requireAdmin>>['supabase'],
  rows: StudentFields[],
): Promise<unknown[]> {
  try {
    const { data, error } = await supabase.rpc('import_students_with_consent', { p_rows: rows })
    if (!error && Array.isArray(data) && data.length === rows.length) return data
  } catch {
    // A lost response can follow a commit. Never repeat a creation automatically.
  }
  return []
}

function rejectedRow(row: number, reason: string): ImportIssue {
  return { row, reason, action: 'correct' }
}

function importIssue(row: number, receipt: unknown): ImportIssue {
  if (receipt && typeof receipt === 'object' && 'error' in receipt && Object.keys(receipt).length === 1) {
    switch (receipt.error) {
      case 'invalid_date': return rejectedRow(row, INVALID_BIRTH_DATE)
      case 'invalid_input': return rejectedRow(row, 'Check the student details and correct invalid fields.')
      case 'rejected': return rejectedRow(row, 'The centre could not accept this row. Check the student details.')
    }
  }
  return { row, action: 'verify', reason: CREATE_UNCONFIRMED }
}

export async function bulkImportStudents(
  rows: StudentInput[],
  consentAttested: boolean
): Promise<BulkImportResult> {
  const { error: authErr, supabase } = await requireAdmin()
  if (authErr) return { error: authErr, created: 0, skipped: [] }

  if (consentAttested !== true) {
    return {
      error: 'Parent/guardian consent must be attested for all imported students.',
      created: 0,
      skipped: [],
    }
  }

  if (!Array.isArray(rows) || rows.length === 0) {
    return { error: 'No rows to import.', created: 0, skipped: [] }
  }
  if (rows.length > BULK_IMPORT_MAX_ROWS) {
    return {
      error: IMPORT_LIMIT_MESSAGE,
      created: 0,
      skipped: [],
    }
  }

  const skipped: BulkImportResult['skipped'] = []
  const pending: { row: number; fields: StudentFields }[] = []
  const today = todayInTz()
  for (const [index, input] of rows.entries()) {
    const row = index + 1
    if (!isStudentInput(input)) {
      skipped.push(rejectedRow(row, 'Student fields must be text'))
      continue
    }
    const fields = studentFields(input)
    if (!fields.full_name) skipped.push(rejectedRow(row, 'Missing name'))
    else if (fields.notes && NRIC_RE.test(fields.notes)) skipped.push(rejectedRow(row, 'Notes contain an NRIC/FIN'))
    else if (fields.date_of_birth && !isBirthDate(fields.date_of_birth, today)) {
      skipped.push(rejectedRow(row, INVALID_BIRTH_DATE))
    } else pending.push({ row, fields })
  }

  const importedIds = new Set<string>()
  for (let i = 0; i < pending.length; i += IMPORT_BATCH_SIZE) {
    const batch = pending.slice(i, i + IMPORT_BATCH_SIZE)
    const receipts = await importBatch(supabase, batch.map(item => item.fields))
    for (const [index, { row, fields }] of batch.entries()) {
      const id = confirmedStudentId(receipts[index], fields)
      if (id && !importedIds.has(id)) importedIds.add(id)
      else skipped.push(importIssue(row, receipts[index]))
    }
  }
  skipped.sort((a, b) => a.row - b.row)

  if (pending.length) refreshStudentLists()
  return { error: null, created: importedIds.size, skipped }
}

/**
 * Withdraw a consent (PDPA s16). Appends a `withdrawn` row to the ledger.
 */
export async function withdrawConsent(
  studentId: string,
  consentType: string
): Promise<{ error: string | null }> {
  const { error: authErr, supabase } = await requireAdmin()
  if (authErr) return { error: authErr }

  try {
    const { data, error, status } = await supabase.rpc('record_admin_consent', {
      p_student_id: studentId,
      p_consent_type: consentType,
      p_status: 'withdrawn',
      p_source_note: 'Admin withdrawal',
    })
    if (status === 0 || status >= 500) return { error: WITHDRAWAL_UNCONFIRMED }
    if (error) return { error: error.message || WITHDRAWAL_UNCONFIRMED }
    if (typeof data !== 'string' || !UUID_RE.test(data)) return { error: WITHDRAWAL_UNCONFIRMED }
  } catch {
    return { error: WITHDRAWAL_UNCONFIRMED }
  }

  revalidatePath(`/students/${studentId}`)
  return { error: null }
}

/**
 * Pseudonymise a student (legacy RPC name retained for compatibility) —
 * redacts direct identifiers and rotates the attendance identity, but retains
 * longitudinal session facts that may remain linkable in a small cohort.
 */
export async function anonymiseStudent(studentId: string): Promise<{ error: string | null }> {
  const { error: authErr, user } = await requireAdmin()
  if (authErr || !user) return { error: authErr ?? 'Not authenticated.' }

  const adminClient = await createAdminClient()

  try {
    await removeStudentPrivateFiles(adminClient, studentId)
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Could not erase private files.' }
  }

  const { error } = await adminClient.rpc('anonymise_student_secure', {
    p_student_id: studentId,
    p_actor_id: user.id,
  })
  if (error) return { error: error.message }
  refreshStudentLists()

  try {
    // The database mutation removes parent links and the student row, so
    // untrusted clients can no longer upload into this prefix. Sweep again to
    // catch an object uploaded between the preflight sweep and the RPC commit.
    await removeStudentPrivateFiles(adminClient, studentId)
    await acknowledgeStudentStorageCleanup(adminClient, studentId)
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'Unknown Storage error.'
    return { error: `Student pseudonymised, but final private-file cleanup failed: ${detail}` }
  }

  return { error: null }
}

/**
 * Hard erase a student (PDPA s25, explicit erasure request) — deletes the
 * record and scrubs audit snapshots through the trusted server-only workflow.
 */
export async function eraseStudent(studentId: string): Promise<{ error: string | null }> {
  const { error: authErr, user } = await requireAdmin()
  if (authErr || !user) return { error: authErr ?? 'Not authenticated.' }

  const adminClient = await createAdminClient()

  try {
    await removeStudentPrivateFiles(adminClient, studentId)
    await acknowledgeStudentStorageCleanup(adminClient, studentId)
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Could not erase private files.' }
  }

  const { error } = await adminClient.rpc('erase_student_secure', {
    p_student_id: studentId,
    p_actor_id: user.id,
  })
  if (error) return { error: error.message }
  refreshStudentLists()

  try {
    await removeStudentPrivateFiles(adminClient, studentId)
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'Unknown Storage error.'
    return { error: `Student erased, but final private-file cleanup failed: ${detail}` }
  }

  return { error: null }
}

/**
 * Subject-access export (PDPA s21) — returns the full personal-data bundle for
 * a student as a JSON string. The RPC also logs a data_disclosures row.
 */
export async function exportStudentData(
  studentId: string
): Promise<{ error: string | null; json: string | null }> {
  const { error: authErr, supabase } = await requireAdmin()
  if (authErr) return { error: authErr, json: null }

  const { data, error } = await supabase.rpc('export_student_personal_data', {
    p_student_id: studentId,
  })
  if (error) return { error: error.message, json: null }

  return { error: null, json: JSON.stringify(data, null, 2) }
}
