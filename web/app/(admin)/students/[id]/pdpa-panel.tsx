'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Download } from 'lucide-react'
import {
  anonymiseStudent,
  eraseStudent,
  exportStudentData,
  withdrawConsent,
} from '@/app/actions/students'
import type { ConsentRecord } from '@/lib/queries/pdpa'

function downloadExport(studentId: string, json: string) {
  const link = document.createElement('a')
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
  try {
    link.href = url
    link.download = `pdpa-export-${studentId}-${new Date().toISOString().slice(0, 10)}.json`
    document.body.appendChild(link)
    link.click()
  } finally {
    link.remove()
    URL.revokeObjectURL(url)
  }
}

type Removal = 'pseudonymise' | 'erase'

export function PdpaPanel({
  studentId,
  studentName,
  consent,
}: {
  studentId: string
  studentName: string
  consent: ConsentRecord[]
}) {
  const router = useRouter()
  const [error, setError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<Removal | null>(null)
  const [isPending, startTransition] = useTransition()

  function handleExport() {
    setError(null)
    startTransition(async () => {
      const failure = 'Export failed.'
      try {
        const { error, json } = await exportStudentData(studentId)
        if (error || !json) setError(error ?? failure)
        else downloadExport(studentId, json)
      } catch {
        setError(failure)
      }
    })
  }

  function handleWithdraw(consentType: string) {
    setError(null)
    startTransition(async () => {
      const { error } = await withdrawConsent(studentId, consentType)
      if (error) setError(error)
    })
  }

  function handleRemoval(action: Removal) {
    setError(null)
    startTransition(async () => {
      const remove = action === 'pseudonymise' ? anonymiseStudent : eraseStudent
      const { error } = await remove(studentId)
      if (error) {
        setError(error)
        setConfirm(null)
      } else {
        router.push('/students')
      }
    })
  }

  return (
    <section className="panel text-sm">
      <div className="panel-head">
        <h2 className="section-title">Privacy &amp; consent</h2>
      </div>
      <div className="panel-body space-y-4">
        {!consent.length ? (
          <p className="text-muted-foreground">No consent records.</p>
        ) : (
          <ul className="space-y-4">
            {consent.map(c => (
              <li key={c.consentType}>
                <p className="font-semibold first-letter:uppercase">{c.consentType.replaceAll('_', ' ')}</p>
                <p className="text-muted-foreground first-letter:uppercase">
                  {c.method.replaceAll('_', ' ')}
                  {c.noticeVersion && ` · notice v${c.noticeVersion}`}
                </p>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  {c.status === 'granted' ? (
                    <>
                      <span className="rounded-lg bg-emerald-50 px-2 py-1 font-semibold text-emerald-800">Granted</span>
                      <button
                        onClick={() => handleWithdraw(c.consentType)}
                        disabled={isPending || !!confirm}
                        className="btn btn-secondary"
                      >
                        Withdraw<span className="sr-only"> {c.consentType.replaceAll('_', ' ')} consent</span>
                      </button>
                    </>
                  ) : (
                    <span className="rounded-lg bg-rose-50 px-2 py-1 font-semibold text-rose-800">Withdrawn</span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}

        <button onClick={handleExport} disabled={isPending || !!confirm} className="btn btn-secondary">
          <Download size={16} aria-hidden /> Export student data (JSON)
        </button>
        <div className="border-t pt-4">
          {!confirm ? (
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => { setError(null); setConfirm('pseudonymise') }}
                disabled={isPending}
                className="btn btn-secondary text-amber-900"
              >
                Pseudonymise
              </button>
              <button
                onClick={() => { setError(null); setConfirm('erase') }}
                disabled={isPending}
                className="btn btn-secondary text-rose-800"
              >
                Erase
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="notice notice-warning" role="alert">
                {confirm === 'pseudonymise' ? (
                  <p>
                    Redact <strong>{studentName}</strong>’s direct identifiers and rotate the attendance identity?
                    Session history remains and could still identify this student in a small cohort.
                  </p>
                ) : (
                  <p>Permanently erase <strong>{studentName}</strong>’s record and scrub audit snapshots?</p>
                )}
                <p className="mt-1 font-semibold">This cannot be undone.</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button onClick={() => setConfirm(null)} disabled={isPending} className="btn btn-secondary">Cancel</button>
                <button onClick={() => handleRemoval(confirm)} disabled={isPending} className="btn btn-danger">
                  {confirm === 'pseudonymise' ? 'Yes, pseudonymise' : 'Yes, erase permanently'}
                </button>
              </div>
            </div>
          )}
        </div>

        {isPending && <p role="status" className="text-muted-foreground">Processing request…</p>}
        {error && <p role="alert" className="notice notice-error">{error}</p>}
      </div>
    </section>
  )
}
