'use client'

import { Link } from '@/components/link'
import { useState } from 'react'
import { LockKeyhole, Pencil } from 'lucide-react'
import { prepareSignInBoard, saveKioskAttendance } from '@/app/actions/mobile'
import type { KioskEntry } from '@/lib/mobile-queries'
import { statusLabel, type AttendanceStatus } from '@/lib/status'
import { ActionDialog } from '@/components/action-dialog'
import { MarkLabel, RollCallList, useRegisterActions } from './roll-call'

const corrections = [
  { status: 'present', informed: null },
  { status: 'late', informed: null },
  { status: 'absent', informed: true },
  { status: 'absent', informed: false },
  { status: null, informed: null },
] as const

function ClosedEntry({ entry }: { entry: KioskEntry }) {
  const open = entry.sessions.filter(session => !session.closed)
  return (
    <div className="p-4">
      <h2 className="font-bold">{entry.fullName}</h2>
      <p className="mt-0.5 text-sm text-muted-foreground">{entry.sessions.map(session => session.className).join(' · ')}</p>
      <MarkLabel entry={entry} board />
      <p className="mt-2 flex items-center gap-2 text-sm font-semibold text-muted-foreground">
        <LockKeyhole size={16} aria-hidden className="shrink-0" />
        {open.length ? 'A class has ended. Use an open register to make changes.' : 'Sign-in closed · Read only'}
      </p>
      {open.map(({ id, className }) => (
        <Link key={id} className="text-link flex min-h-11 items-center text-sm" href={`/mobile/sessions/${id}`}>
          Open {className} register
        </Link>
      ))}
    </div>
  )
}

export function SignInBoard({ entries }: { entries: KioskEntry[] }) {
  const { feedback, busy, run } = useRegisterActions()
  const [editing, setEditing] = useState<string | null>(null)
  const [prepared, setPrepared] = useState(false)
  const selected = editing && entries.find(entry => entry.studentId === editing)
  const preparing = Boolean(feedback.prepare?.saving)

  function save(entry: KioskEntry, action: 'sign_in' | AttendanceStatus, informed: boolean | null = null) {
    if (preparing || entry.sessions.some(session => session.closed)) return
    setEditing(null)
    const label = action === 'sign_in' ? 'Signing in…'
      : action ? 'Saving · ' + statusLabel(action, informed) + '…' : 'Clearing mark…'
    const observed = entry.sessions.map(({ id, markedAt }) => ({ id, markedAt }))
    run(entry.studentId, label, () => saveKioskAttendance(entry.studentId, observed, action ?? 'clear', informed))
  }

  const prepare = (
    <button
      type="button"
      className={`btn ${entries.length ? 'btn-secondary' : 'btn-primary'}`}
      disabled={busy}
      onClick={() => run('prepare', 'Preparing…', prepareSignInBoard, () => setPrepared(true))}
    >
      {feedback.prepare?.saving ?? 'Prepare today’s board'}
    </button>
  )

  if (!entries.length) {
    return (
      <div className="panel empty-state space-y-3">
        <h2 className="section-title">No students on the board</h2>
        <p role="status">{prepared
          ? 'Check today’s class schedule and enrolments.'
          : 'Prepare the board to create today’s scheduled sessions.'}</p>
        {prepare}
        {feedback.prepare?.error && <p role="alert" className="notice notice-error">{feedback.prepare.error}</p>}
      </div>
    )
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="flex-[1_1_15rem] text-sm text-muted-foreground">
          Sign in once for all listed classes. Late arrivals are marked automatically.
        </p>
        {prepare}
      </div>
      {feedback.prepare?.error && <p role="alert" className="notice notice-error">{feedback.prepare.error}</p>}
      <RollCallList entries={entries} feedback={feedback} board>
        {entry => {
          if (entry.sessions.some(session => session.closed)) return <ClosedEntry entry={entry} />
          const saving = feedback[entry.studentId]?.saving
          const classes = entry.sessions.map(session => session.className).join(' · ')
          const changeLabel = `Change attendance for ${entry.fullName}, ${classes}`
          return (
            <div className="flex items-center gap-1 pr-2 sm:pr-3">
              <button
                type="button"
                disabled={preparing || Boolean(saving)}
                aria-label={entry.status ? `${changeLabel}, ${statusLabel(entry.status, entry.absenceInformed)}` : `Sign in ${entry.fullName}, ${classes}`}
                onClick={() => entry.status ? setEditing(entry.studentId) : save(entry, 'sign_in')}
                className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-3.5 text-left hover:bg-brand-soft/50 active:bg-brand-soft disabled:opacity-75 sm:px-5"
              >
                <span className="min-w-0 flex-[1_1_8rem]">
                  <span className="block font-bold leading-snug text-brand-ink">{entry.fullName}</span>
                  <span className="mt-0.5 block text-sm text-muted-foreground">{classes}</span>
                  <MarkLabel entry={entry} saving={saving} board />
                </span>
                {entry.status ? (
                  <span className="inline-flex min-h-11 items-center gap-2 text-sm font-bold text-brand">
                    Change <Pencil size={16} aria-hidden />
                  </span>
                ) : (
                  <span className="inline-flex min-h-11 items-center justify-center rounded-lg bg-brand px-2.5 text-sm font-bold text-white">
                    Sign in
                  </span>
                )}
              </button>
              {!entry.status && (
                <button
                  type="button"
                  aria-label={changeLabel}
                  disabled={preparing || Boolean(saving)}
                  onClick={() => setEditing(entry.studentId)}
                  className="grid size-11 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-brand-soft hover:text-brand"
                ><Pencil size={17} aria-hidden /></button>
              )}
            </div>
          )
        }}
      </RollCallList>

      {selected && !selected.sessions.some(session => session.closed) && (
        <ActionDialog title="Change attendance" onClose={() => setEditing(null)}>
          <p className="font-bold">{selected.fullName}</p>
          <MarkLabel entry={selected} board />
          <p className="mt-1 mb-4 text-sm text-muted-foreground">Applies to {selected.sessions.map(session => session.className).join(' · ')}</p>
          <div className="grid gap-2">
            {selected.status === 'absent' && (
              <button type="button" className="btn btn-primary min-h-12" onClick={() => save(selected, 'sign_in')}>
                Sign in now
              </button>
            )}
            {corrections.map(({ status, informed }) => {
              if (status === 'present' && (!selected.status || selected.status === 'absent')) return null
              const label = statusLabel(status, informed)
              const active = selected.status === status && (status !== 'absent' || selected.absenceInformed === informed)
              return (
                <button
                  key={label}
                  type="button"
                  className="btn btn-secondary min-h-11 aria-pressed:bg-brand-soft"
                  aria-pressed={active}
                  disabled={active}
                  onClick={() => save(selected, status, informed)}
                >{status === null && selected.status ? 'Clear mark · ' : ''}{label}</button>
              )
            })}
          </div>
        </ActionDialog>
      )}
    </div>
  )
}
