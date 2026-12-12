'use client'

import { useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Upload } from 'lucide-react'
import {
  finalizeResultSlipUpload,
  prepareResultSlipUpload,
} from '@/app/actions/parent-portal'

const ALLOWED_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png'])
const MAX_BYTES = 10 * 1024 * 1024

function optionalNumber(formData: FormData, name: string): number | null {
  const raw = String(formData.get(name) ?? '').trim()
  return raw ? Number(raw) : null
}

function examDetails(formData: FormData) {
  return {
    examName: String(formData.get('exam_name') ?? ''),
    subject: String(formData.get('subject') ?? '') || null,
    score: optionalNumber(formData, 'score'),
    maxScore: optionalNumber(formData, 'max_score'),
  }
}

export function UploadForm({ studentId }: { studentId: string }) {
  const router = useRouter()
  const formRef = useRef<HTMLFormElement>(null)
  const attempt = useRef<{
    file: File
    path: string
    token: string
    uploaded: boolean
    recoveryRequired: boolean
    editMetadata: boolean
    upload: Parameters<typeof finalizeResultSlipUpload>[1]
  } | null>(null)
  const [recoveryRequired, setRecoveryRequired] = useState(false)
  const [metadataLocked, setMetadataLocked] = useState(false)
  const [hasAttempt, setHasAttempt] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (isPending) return
    setSaved(false)
    setError(null)
    const formData = new FormData(e.currentTarget)
    const file = formData.get('file')
    startTransition(async () => {
      if (!attempt.current && (!(file instanceof File) || file.size === 0)) {
        setError('Choose a non-empty file to upload.')
        return
      }
      if (!attempt.current && file instanceof File && !ALLOWED_TYPES.has(file.type)) {
        setError('File must be a PDF, JPG, or PNG.')
        return
      }
      if (!attempt.current && file instanceof File && file.size > MAX_BYTES) {
        setError('Choose a file that’s 10 MB or smaller.')
        return
      }

      try {
        if (!attempt.current && file instanceof File) {
          const prepared = await prepareResultSlipUpload(
            studentId,
            file.name,
            file.type,
            file.size,
          )
          if (prepared.error || !prepared.path || !prepared.token) {
            setError(prepared.error ?? 'Could not prepare the upload.')
            return
          }

          attempt.current = {
            file,
            path: prepared.path,
            token: prepared.token,
            uploaded: false,
            editMetadata: false,
            recoveryRequired: false,
            upload: {
              path: prepared.path,
              fileType: file.type,
              fileSize: file.size,
              ...examDetails(formData),
            },
          }
        }
        setHasAttempt(true)
        const current = attempt.current
        if (!current) return
        if (current.editMetadata) {
          current.upload = { ...current.upload, ...examDetails(formData) }
          current.editMetadata = false
        }
        setMetadataLocked(true)
        if (!current.uploaded) {
          const { createClient } = await import('@/lib/supabase/client')
          const supabase = createClient()
          const { error: uploadError } = await supabase.storage
            .from('result-slips')
            .uploadToSignedUrl(current.path, current.token, current.file, {
              contentType: current.file.type,
            })
          // A lost response can look like a duplicate. Only server verification proves success.
          const alreadyPresent = uploadError && (
            uploadError.statusCode === '409' ||
            ('code' in uploadError && uploadError.code === 'ResourceAlreadyExists') ||
            uploadError.message === 'The resource already exists' ||
            uploadError.message === 'Resource already exists'
          )
          if (uploadError && !alreadyPresent) {
            setError('Could not upload the file. Please try again.')
            return
          }

          current.uploaded = true
        }

        const wasAmbiguous = current.recoveryRequired
        // A thrown/lost action response may conceal a commit too.
        current.recoveryRequired = true
        setRecoveryRequired(true)
        const result = await finalizeResultSlipUpload(studentId, current.upload)
        const { error } = result
        if (error) {
          // Validation of the unchanged payload proves it could never finalize.
          current.recoveryRequired = result.kind !== 'validation' && (wasAmbiguous || result.kind === 'ambiguous')
          setRecoveryRequired(current.recoveryRequired)
          current.editMetadata = !current.recoveryRequired && result.kind === 'validation'
          setMetadataLocked(!current.editMetadata)
          setError(error)
        } else {
          setRecoveryRequired(false)
          attempt.current = null
          setHasAttempt(false)
          setMetadataLocked(false)
          formRef.current?.reset()
          setSaved(true)
          router.refresh()
        }
      } catch {
        setError('Could not complete the upload. Please try again to resume it.')
      }
    })
  }

  return (
    <form
      ref={formRef}
      onSubmit={handleSubmit}
      onChange={() => setSaved(false)}
      aria-busy={isPending}
      autoComplete="off"
    >
      <fieldset disabled={isPending || metadataLocked} className="grid min-w-0 grid-cols-2 gap-4 sm:grid-cols-4">
        <div className="col-span-2 sm:col-span-4">
          <label htmlFor="exam-name" className="field-label">Exam name</label>
          <input id="exam-name" name="exam_name" maxLength={200} placeholder="e.g. Mid-year Mathematics" required className="field" />
        </div>
        <div className="col-span-2">
          <label htmlFor="exam-subject" className="field-label">
            Subject <span className="font-normal text-muted-foreground">(optional)</span>
          </label>
          <input id="exam-subject" name="subject" maxLength={100} className="field" />
        </div>
        <div>
          <label htmlFor="exam-score" className="field-label">
            Score <span className="font-normal text-muted-foreground">(optional)</span>
          </label>
          <input id="exam-score" name="score" type="number" min={0} step="any" inputMode="decimal" className="field" />
        </div>
        <div>
          <label htmlFor="exam-max" className="field-label">
            Out of <span className="font-normal text-muted-foreground">(optional)</span>
          </label>
          <input id="exam-max" name="max_score" type="number" min={0} step="any" inputMode="decimal" className="field" />
        </div>
        <div className="col-span-2 mb-2 sm:col-span-4">
          <label htmlFor="slip-file" className="field-label">Result slip file</label>
          <p id="slip-formats" className="text-sm text-muted-foreground">PDF, JPG or PNG, up to 10 MB.</p>
        </div>
      </fieldset>
      <input
        id="slip-file"
        name="file"
        type="file"
        accept="application/pdf,image/jpeg,image/png"
        aria-describedby="slip-formats"
        required
        disabled={isPending || hasAttempt}
        className="field block min-w-0 cursor-pointer overflow-hidden text-ellipsis file:mr-3 file:cursor-pointer file:rounded-md file:bg-brand-soft file:px-3 file:py-2 file:font-semibold file:text-brand"
      />
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button type="submit" disabled={isPending} className="btn btn-primary w-full sm:w-auto">
          <Upload size={17} aria-hidden />
          {isPending ? 'Uploading…' : recoveryRequired ? 'Retry recovery' : hasAttempt ? 'Resume upload' : 'Upload slip'}
        </button>
        {hasAttempt && !recoveryRequired && (
          <button
            type="button"
            disabled={isPending}
            onClick={() => {
              attempt.current = null
              setHasAttempt(false)
              setMetadataLocked(false)
              setError(null)
              const fileInput = formRef.current?.elements.namedItem('file')
              if (fileInput instanceof HTMLInputElement) fileInput.value = ''
            }}
            className="btn btn-secondary w-full sm:w-auto"
          >
            Change file
          </button>
        )}
      </div>
      {error && <p role="alert" className="notice notice-error mt-3">{error}</p>}
      {saved && <p role="status" className="notice notice-success mt-3">Result slip sent to TAVA for review.</p>}
    </form>
  )
}
