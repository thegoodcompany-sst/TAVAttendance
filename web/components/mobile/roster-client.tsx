'use client'

import { updateSessionNote } from '@/app/actions/sessions'
import { useState } from 'react'
import { FileText, LockKeyhole } from 'lucide-react'
import { clearAttendance, endClass, markAttendance, markRemainingAbsent } from '@/app/actions/mobile'
import type { MobileRosterEntry } from '@/lib/mobile-queries'
import { rosterStatusLabel, type AttendanceStatus } from '@/lib/status'
import { ActionDialog } from '@/components/action-dialog'
import { MarkLabel, RollCallList, useRegisterActions } from './roll-call'

const choices = {
  present: 'border-emerald-200 text-emerald-800 aria-[pressed=false]:hover:bg-emerald-50 aria-pressed:border-emerald-700 aria-pressed:bg-emerald-700 aria-pressed:text-white',
  late: 'border-amber-300 text-amber-800 aria-[pressed=false]:hover:bg-amber-50 aria-pressed:border-accent-marigold aria-pressed:bg-accent-marigold aria-pressed:text-brand-ink',
  absent: 'border-rose-200 text-rose-700 aria-[pressed=false]:hover:bg-rose-50 aria-pressed:border-rose-700 aria-pressed:bg-rose-700 aria-pressed:text-white',
}

type RegisterProps = {
  sessionId: string
  roster: MobileRosterEntry[]
  initialNotes: string | null
  readOnlyReason: string | null
}

export function RosterClient({ sessionId, roster, initialNotes, readOnlyReason }: RegisterProps) {
  const { feedback, busy, run } = useRegisterActions()
  const [absenceFor, setAbsenceFor] = useState<string | null>(null)
  const [showNotes, setShowNotes] = useState(false)
  const [draft, setDraft] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<'rest' | 'end' | null>(null)
  const unmarked = roster.filter(entry => !entry.status)
  const student = absenceFor && roster.find(entry => entry.studentId === absenceFor)
  const locked = Boolean(readOnlyReason || feedback.rest?.saving || feedback.end?.saving)

  function mark(entry: MobileRosterEntry, status: AttendanceStatus, informed: boolean | null = null) {
    if (locked) return
    if (status === 'absent' && informed === null) {
      setAbsenceFor(entry.studentId)
      return
    }
    setAbsenceFor(null)
    run(entry.studentId, status ? `Saving · ${rosterStatusLabel(status, informed)}…` : 'Clearing mark…', () =>
      status
        ? markAttendance(sessionId, entry.studentId, status, entry.markedAt, informed)
        : clearAttendance(sessionId, entry.studentId, entry.markedAt)
    )
  }

  function finish() {
    if (locked || busy) return
    setConfirm(null)
    if (confirm === 'rest') {
      run('rest', 'Marking absences…', () => markRemainingAbsent(sessionId, unmarked.map(entry => entry.studentId)))
    } else if (confirm === 'end') {
      run('end', 'Ending class…', () => endClass(sessionId))
    }
  }

  function saveNotes() {
    if (locked || initialNotes === null) return
    run('notes', 'Saving notes…', () => updateSessionNote(sessionId, draft ?? initialNotes), () => {
      setDraft(null)
      setShowNotes(false)
    })
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
        {readOnlyReason ? (
          <p className="flex flex-1 items-center gap-2"><LockKeyhole size={16} aria-hidden className="shrink-0" />{readOnlyReason}</p>
        ) : roster.length > 0 && <p className="flex-1">Tap a selected mark again to clear it.</p>}
        {initialNotes !== null && (
          <button
            type="button"
            className="btn btn-secondary"
            aria-expanded={showNotes}
            aria-controls="session-notes"
            disabled={Boolean(feedback.notes?.saving)}
            onClick={() => setShowNotes(!showNotes)}
          >
            <FileText size={16} aria-hidden /> Notes{draft !== null && !readOnlyReason && ' (draft)'}
          </button>
        )}
      </div>

      {initialNotes !== null && showNotes && (
        <section id="session-notes" className="panel panel-body space-y-3">
          <h2 className="section-title">Session notes</h2>
          {readOnlyReason ? (
            <p className="whitespace-pre-wrap text-sm">{initialNotes || 'No notes for this session.'}</p>
          ) : (
            <>
              <label className="block">
                <span className="field-label">Staff only. Leave out NRIC and FIN numbers.</span>
                <textarea
                  className="field"
                  rows={4}
                  value={draft ?? initialNotes}
                  disabled={locked || Boolean(feedback.notes?.saving)}
                  onChange={event => setDraft(event.target.value)}
                />
              </label>
              {feedback.notes?.error && <p role="alert" className="notice notice-error">{feedback.notes.error}</p>}
              <button type="button" className="btn btn-primary" disabled={busy} onClick={saveNotes}>
                {feedback.notes?.saving ?? 'Save notes'}
              </button>
            </>
          )}
        </section>
      )}

      {roster.length === 0 ? (
        <p className="panel empty-state">No students are enrolled for this session.</p>
      ) : (
        <RollCallList entries={roster} feedback={feedback}>
          {entry => (
            <div className={`grid items-center gap-2.5 p-3.5 sm:gap-4 sm:px-5 ${readOnlyReason ? '' : 'sm:grid-cols-2'}`}>
              <div className={readOnlyReason ? 'min-w-0 sm:flex sm:flex-wrap sm:justify-between sm:gap-3' : 'min-w-0'}>
                <h2 className="font-bold leading-snug text-brand-ink">{entry.fullName}</h2>
                <MarkLabel entry={entry} saving={feedback[entry.studentId]?.saving ?? (!entry.status ? feedback.rest?.saving : undefined)} />
              </div>
              {!readOnlyReason && (
                <div className="grid grid-cols-3 gap-1.5" role="group" aria-label={`Attendance for ${entry.fullName}`}>
                  {(['present', 'late', 'absent'] as const).map(status => {
                    const active = entry.status === status
                    const label = rosterStatusLabel(status)
                    return (
                      <button
                        key={status}
                        type="button"
                        aria-pressed={active}
                        aria-label={active ? `Clear ${label} for ${entry.fullName}` : `Mark ${entry.fullName} ${label}`}
                        disabled={locked || Boolean(feedback[entry.studentId]?.saving)}
                        onClick={() => mark(entry, active ? null : status)}
                        className={`min-h-11 rounded-lg border px-1 py-2 text-sm font-bold disabled:opacity-60 ${choices[status]}`}
                      >
                        {label}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          )}
        </RollCallList>
      )}

      {!readOnlyReason && (
        <div className="space-y-3">
          {(feedback.end?.error || feedback.rest?.error) && (
            <p role="alert" className="notice notice-error">{feedback.end?.error || feedback.rest?.error}</p>
          )}
          <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
            {unmarked.length > 0 && (
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setConfirm('rest')}>
                {feedback.rest?.saving ?? `Mark remaining absent (${unmarked.length})`}
              </button>
            )}
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => setConfirm('end')}>
              {feedback.end?.saving ?? 'End class'}
            </button>
          </div>
        </div>
      )}

      {student && !locked && (
        <ActionDialog title="Mark absent" onClose={() => setAbsenceFor(null)}>
          <p className="font-bold">{student.fullName}</p>
          <p className="mt-1 mb-4 text-sm text-muted-foreground">Did the family give advance notice? Both choices count as an absence.</p>
          <div className="grid gap-2">
            <button type="button" className="btn btn-secondary min-h-12" onClick={() => mark(student, 'absent', true)}>Absent (informed)</button>
            <button type="button" className="btn btn-secondary min-h-12" onClick={() => mark(student, 'absent', false)}>Absent (no notice)</button>
          </div>
        </ActionDialog>
      )}

      {confirm && !locked && (
        <ActionDialog title={confirm === 'end' ? 'End class?' : 'Mark everyone remaining absent?'} onClose={() => setConfirm(null)}>
          <p className="text-sm text-muted-foreground">
            {confirm === 'end'
              ? initialNotes === null ? 'Ending class locks attendance.' : 'Ending class locks attendance and session notes.'
              : 'This marks every unmarked student in the class as absent with no notice, including students outside your search.'}
          </p>
          {unmarked.length > 0 && <p className="mt-2 text-sm font-semibold">Still unmarked in this class · {unmarked.length}</p>}
          {confirm === 'end' && draft !== null && <p className="notice notice-warning mt-2">You still have unsaved notes.</p>}
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <button type="button" className="btn btn-secondary" onClick={() => setConfirm(null)}>Cancel</button>
            <button type="button" className="btn btn-danger" disabled={busy} onClick={finish}>
              {confirm === 'end' ? 'End class' : `Mark ${unmarked.length} absent`}
            </button>
          </div>
        </ActionDialog>
      )}
    </div>
  )
}
