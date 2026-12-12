import type { SupabaseClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'
import { collectRanges } from './pages'

const SIGN_BATCH_SIZE = 100
const SIGN_CONCURRENCY = 4

export type ResultSlipRow = {
  id: string
  exam_name: string | null
  exam_date: string | null
  subject: string | null
  score: number | null
  max_score: number | null
  file_path: string | null
  uploaded_at: string
  acknowledged_at: string | null
}

type AdminSlip = ResultSlipRow & {
  student_id: string
  student: { full_name: string } | null
}

export async function withResultSlipFiles<T extends ResultSlipRow>(
  slips: T[],
  options: {
    studentId: (slip: T) => string
    client: () => Promise<SupabaseClient> | SupabaseClient
    expiresIn: number
  },
) {
  // Check ownership per row, even if another student legitimately uses the same path.
  const paths = slips.map(slip => {
    const path = slip.file_path
    if (!path) return null
    const [folder, objectName, ...extra] = path.split('/')
    return extra.length === 0 && folder === options.studentId(slip) &&
      /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/.test(objectName ?? '') ? path : null
  })
  const requested = [...new Set(paths.filter(path => path !== null))]
  const urls = new Map<string, string>()
  if (requested.length > 0) {
    const client = await options.client()
    const bucket = client.storage.from('result-slips')
    async function sign(batch: string[]) {
      const result = await bucket.createSignedUrls(batch, options.expiresIn).catch(() => null)
      if (!result || result.error || !Array.isArray(result.data)) return
      // A partial, unordered response can only supply links for its own batch.
      const expected = new Set(batch)
      for (const file of result.data) {
        if (file && !file.error && file.path && expected.has(file.path) && file.signedUrl) {
          urls.set(file.path, file.signedUrl)
        }
      }
    }
    let offset = 0
    while (offset < requested.length) {
      const pending = []
      while (offset < requested.length && pending.length < SIGN_CONCURRENCY) {
        pending.push(sign(requested.slice(offset, offset + SIGN_BATCH_SIZE)))
        offset += SIGN_BATCH_SIZE
      }
      await Promise.all(pending)
    }
  }
  return slips.map(({ file_path, ...slip }, index) => ({
    ...slip,
    hasFile: file_path != null,
    fileUrl: urls.get(paths[index] ?? '') ?? null,
  }))
}

export async function getAdminResultSlips() {
  const supabase = await createClient()
  const data = await collectRanges<AdminSlip>('getAdminResultSlips', offset => supabase
    .from('result_slips')
    .select('id, student_id, exam_name, exam_date, subject, score, max_score, file_path, uploaded_at, acknowledged_at, student:students(full_name)', { count: 'exact' })
    .order('uploaded_at', { ascending: false })
    .order('id')
    .range(offset, offset + 999)
    .returns<AdminSlip[]>()).catch(() => {
      throw new Error('Could not load result slips.')
    })

  return withResultSlipFiles(data, {
    studentId: slip => slip.student_id,
    client: () => supabase,
    expiresIn: 60 * 60,
  })
}
