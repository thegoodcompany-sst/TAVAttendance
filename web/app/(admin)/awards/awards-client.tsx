'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Check } from 'lucide-react'
import { giveAward, type AwardType } from '@/app/actions/awards'
import type { AwardCandidate, GivenAward } from '@/lib/queries/awards'

type Props = {
  period: string
  periods: string[]
  byAttendance: AwardCandidate[]
  byPunctuality: AwardCandidate[]
  given: GivenAward[]
}

const month = new Intl.DateTimeFormat('en-SG', { month: 'long', year: 'numeric', timeZone: 'UTC' })

function monthLabel(period: string) {
  return month.format(Date.parse(`${period}-01`))
}

function metrics(candidate: AwardCandidate, type: AwardType) {
  const { totalSessions, attendancePct, lateCount } = candidate
  const count = `${totalSessions} ${totalSessions === 1 ? 'session' : 'sessions'}`
  return type === 'perfect_attendance'
    ? `${attendancePct}% attended · ${count}`
    : `${lateCount} late · ${count}`
}

export function AwardsClient({ period, periods, byAttendance, byPunctuality, given }: Props) {
  const router = useRouter()
  const [busy, startTransition] = useTransition()
  const [row, setRow] = useState<string>()
  const [error, setError] = useState<string>()
  const [success, setSuccess] = useState<string>()
  const awarded = new Set(given.map(g => `${g.awardType}:${g.studentId}`))
  const categories = [
    { title: 'Perfect attendance', type: 'perfect_attendance', rows: byAttendance },
    { title: 'Punctuality', type: 'punctuality', rows: byPunctuality },
  ] as const

  function changePeriod(next: string) {
    setError(undefined)
    setRow(undefined)
    setSuccess(undefined)
    startTransition(() => router.push(`/awards?period=${next}`, { scroll: false }))
  }

  function give(candidate: AwardCandidate, type: AwardType, title: string) {
    setRow(`${type}:${candidate.studentId}`)
    setError(undefined)
    setSuccess(undefined)
    startTransition(async () => {
      try {
        const result = await giveAward(candidate.studentId, type, period)
        if (result.error) setError(result.error)
        else setSuccess(`${title} awarded to ${candidate.studentName} for ${monthLabel(period)}.`)
      } catch {
        setError('Could not confirm this award. Refresh to check before trying again.')
      }
    })
  }

  return (
    <>
      <div className="panel panel-body flex flex-wrap items-center gap-x-6 gap-y-3">
        <div className="min-w-0 grow basis-48">
          <label className="field-label" htmlFor="award-period">Award month</label>
          <select id="award-period" className="field" disabled={busy} value={period} onChange={e => changePeriod(e.target.value)}>
            {periods.map(p => <option key={p} value={p}>{monthLabel(p)}</option>)}
          </select>
        </div>
        <p className="min-w-0 grow-3 basis-80 text-sm text-muted-foreground">
          The month sets where awards are recorded. Rankings use all-time attendance and show up to 10 students per award.
        </p>
        <span className="sr-only" role="status">{busy && !row ? 'Loading awards' : success}</span>
      </div>

      <div className="grid items-start gap-5 lg:grid-cols-2">
        {categories.map(({ title, type, rows }) => (
          <section key={type} className="panel">
            <div className="panel-head">
              <h2 className="section-title">{title}</h2>
              <span className="text-sm text-muted-foreground">{type === 'perfect_attendance' ? 'Highest rate first' : 'Fewest late arrivals first'}</span>
            </div>
            {rows.length === 0 ? <p className="empty-state">No students have attendance records yet.</p> : (
              <ol className="divide-y divide-border">
                {rows.map(candidate => {
                  const key = `${type}:${candidate.studentId}`
                  const active = row === key
                  return (
                    <li key={key} className="px-4 py-3 sm:px-5">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0 flex-1 basis-32">
                          <p className="text-sm font-semibold [overflow-wrap:anywhere]">{candidate.studentName}</p>
                          <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">{metrics(candidate, type)}</p>
                        </div>
                        {awarded.has(key) ? (
                          <span className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-emerald-800">
                            <Check aria-hidden size={16} /> Awarded
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => give(candidate, type, title)}
                            disabled={busy}
                            aria-label={`Give award for ${title.toLowerCase()} to ${candidate.studentName} for ${monthLabel(period)}`}
                            className="btn btn-secondary text-brand"
                          >
                            {active && busy ? 'Saving…' : 'Give award'}
                          </button>
                        )}
                      </div>
                      {active && error && <p role="alert" className="notice notice-error mt-2 [overflow-wrap:anywhere]">{error}</p>}
                    </li>
                  )
                })}
              </ol>
            )}
          </section>
        ))}
      </div>

      <section className="panel">
        <div className="panel-head">
          <h2 className="section-title">Awards for {monthLabel(period)}</h2>
          <span className="text-sm text-muted-foreground tabular-nums">{given.length} awarded</span>
        </div>
        {given.length === 0 ? (
          <p className="empty-state">No awards recorded for this month yet.</p>
        ) : (
          <ul className="divide-y divide-border text-sm">
            {given.map(g => (
              <li key={g.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3 sm:px-5">
                <span className="min-w-0 font-semibold [overflow-wrap:anywhere]">{g.studentName}</span>
                <span className="text-muted-foreground first-letter:uppercase [overflow-wrap:anywhere]">{g.awardType.replaceAll('_', ' ')}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  )
}
