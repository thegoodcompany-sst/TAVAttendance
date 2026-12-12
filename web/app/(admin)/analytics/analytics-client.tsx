'use client'

import { useState } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { StudentStat } from './summary'

type SortKey = 'studentName' | 'attendancePct' | 'totalSessions' | 'classCount'

const labels = {
  studentName: 'Student',
  classCount: 'Classes',
  totalSessions: 'Sessions',
  attendancePct: 'Attendance',
} satisfies Record<SortKey, string>

function riskBand(pct: number) {
  if (pct >= 95) return { label: 'Excellent', style: 'bg-emerald-50 text-emerald-800' }
  if (pct >= 85) return { label: 'Good', style: 'bg-brand-soft text-brand' }
  if (pct >= 75) return { label: 'Watch', style: 'bg-amber-50 text-amber-900' }
  return { label: 'At risk', style: 'bg-rose-50 text-destructive' }
}

export function StudentAttendanceTable({ students }: { students: StudentStat[] }) {
  const [sortKey, setSortKey] = useState<SortKey>('attendancePct')
  const [asc, setAsc] = useState(false)
  const [showAll, setShowAll] = useState(false)

  const sorted = [...students].sort((a, b) => {
    const order = sortKey === 'studentName'
      ? a.studentName.localeCompare(b.studentName, 'en-SG')
      : a[sortKey] - b[sortKey]
    return asc ? order : -order
  })
  const visible = showAll ? sorted : sorted.slice(0, 25)

  function toggle(key: SortKey) {
    setAsc(key === sortKey ? !asc : key === 'studentName')
    setSortKey(key)
  }

  const Direction = asc ? ArrowUp : ArrowDown

  function header(key: SortKey) {
    const active = sortKey === key
    const Icon = active ? Direction : ArrowUpDown
    return (
      <th
        scope="col"
        className={cn('py-0', key !== 'studentName' && 'text-right')}
        aria-sort={active ? (asc ? 'ascending' : 'descending') : undefined}
      >
        <button
          type="button"
          onClick={() => toggle(key)}
          className={cn('inline-flex min-h-11 items-center gap-1.5 hover:text-brand', active && 'text-brand')}
        >
          {labels[key]} <Icon aria-hidden size={16} />
        </button>
      </th>
    )
  }

  return (
    <section className="panel @container">
      <div className="panel-head">
        <h2 className="section-title">Attendance by student</h2>
        {students.length > 0 && (
          <div className="flex w-full gap-2 @xl:hidden">
            <select
              aria-label="Sort students by"
              className="field min-w-0"
              value={sortKey}
              onChange={e => toggle(e.target.value as SortKey)}
            >
              {Object.entries(labels).map(([key, label]) => (
                <option key={key} value={key}>Sort by {label.toLowerCase()}</option>
              ))}
            </select>
            <button
              type="button"
              className="btn btn-secondary shrink-0"
              aria-label={asc ? 'Sort descending' : 'Sort ascending'}
              onClick={() => toggle(sortKey)}
            >
              <Direction aria-hidden size={18} />
            </button>
          </div>
        )}
      </div>
      {students.length === 0 ? <p className="empty-state">No student attendance recorded yet.</p> : (
        <table className="data-table tabular-nums">
          <caption className="sr-only">All-time attendance by student</caption>
          <thead className="hidden @xl:table-header-group">
            <tr>
              {header('studentName')}
              {header('classCount')}
              {header('totalSessions')}
              {header('attendancePct')}
            </tr>
          </thead>
          <tbody>
            {visible.map(student => {
              const { studentId, studentName, classCount, totalSessions, attendancePct } = student
              const band = riskBand(attendancePct)
              return (
                <tr key={studentId}>
                  <th scope="row" className="font-semibold [overflow-wrap:anywhere]">
                    {studentName}
                    <span className="mt-1 block text-xs font-normal text-muted-foreground @xl:hidden">
                      {classCount} {classCount === 1 ? 'class' : 'classes'} · {totalSessions} {totalSessions === 1 ? 'session' : 'sessions'}
                    </span>
                  </th>
                  <td className="hidden text-right @xl:table-cell">{classCount}</td>
                  <td className="hidden text-right @xl:table-cell">{totalSessions}</td>
                  <td className="text-right">
                    <div className="flex flex-col items-end justify-end gap-1 @xl:flex-row @xl:items-center @xl:gap-3">
                      <strong>{attendancePct}%</strong>
                      <span className={cn('inline-block min-w-18 rounded-full px-2 py-1 text-center text-xs font-semibold', band.style)}>
                        {band.label}
                      </span>
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      {visible.length < students.length && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3">
          <span className="text-sm text-muted-foreground">Showing {visible.length} of {students.length}</span>
          <button className="btn btn-secondary" type="button" onClick={() => setShowAll(true)}>Show all students</button>
        </div>
      )}
    </section>
  )
}
