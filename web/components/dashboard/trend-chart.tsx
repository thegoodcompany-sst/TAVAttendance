'use client'

import { useState } from 'react'
import type { WeeklyAttendancePoint } from '@/lib/queries/analytics'
import type { HealthMetrics } from '@/lib/queries/health'

type Trend = { weekly: WeeklyAttendancePoint[] } | { daily: HealthMetrics['daily'] }
type Point = { date: string; value: number | null; records?: number; errors?: number }

const shortDate = new Intl.DateTimeFormat('en-SG', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const fullDate = new Intl.DateTimeFormat('en-SG', { dateStyle: 'medium', timeZone: 'UTC' })

function weeklyPoints(weeks: WeeklyAttendancePoint[]): Point[] {
  const points: Point[] = []
  for (const week of weeks) {
    // The query omits unmarked weeks. Leave gaps instead of plotting 0% or joining across them.
    const previous = points.at(-1)
    if (previous) {
      const date = new Date(previous.date)
      while (date.setUTCDate(date.getUTCDate() + 7) < Date.parse(week.weekStart)) {
        points.push({ date: date.toISOString().slice(0, 10), value: null })
      }
    }
    points.push({ date: week.weekStart, value: week.attendancePct, records: week.totalRecords })
  }
  return points
}

export function TrendChart(data: Trend) {
  const [selected, setSelected] = useState<number>()
  const weekly = 'weekly' in data
  const points: Point[] = weekly
    ? weeklyPoints(data.weekly)
    : data.daily.map(p => ({ date: p.date, value: p.events, errors: p.errors }))

  if (points.length === 0) return <p className="empty-state">No data for this period.</p>

  const end = points.length - 1
  const active = Math.max(0, Math.min(selected ?? end, end))
  const middle = Math.floor(end / 2)
  const current = points[active]
  const dateLabel = (weekly ? 'Week of ' : '') + fullDate.format(Date.parse(current.date))
  const primary = current.value == null ? 'No records' : weekly
    ? `${current.value}% attended`
    : `${current.value} ${current.value === 1 ? 'event' : 'events'}`
  const secondary = current.errors != null
    ? `${current.errors} ${current.errors === 1 ? 'error' : 'errors'}`
    : current.records != null ? `${current.records} ${current.records === 1 ? 'record' : 'records'}` : null
  const step = weekly ? 25 : Math.max(1, Math.ceil(Math.max(...points.map(p => p.value ?? 0)) / 4))
  const x = (index: number) => end === 0 ? 50 : index * 100 / end
  const y = (value: number) => 100 - value * 100 / (step * 4)

  function path(key: 'value' | 'errors') {
    return points.map((point, i) => {
      const value = point[key]
      if (value == null) return ''
      return `${points[i - 1]?.[key] == null ? 'M' : 'L'}${x(i)} ${y(value)}`
    }).join(' ')
  }

  return (
    <figure className="@container text-sm tabular-nums">
      <figcaption className="mb-6 flex flex-col gap-x-3 gap-y-1 @md:flex-row @md:flex-wrap @md:items-center @md:justify-between">
        <time className="font-semibold" dateTime={current.date}>{dateLabel}</time>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="inline-flex items-center gap-1.5 font-semibold text-brand">
            <span aria-hidden className="w-4 border-t-[3px] border-current" />
            {primary}
          </span>
          {current.errors != null && (
            <span className="inline-flex items-center gap-1.5 font-semibold text-destructive">
              <span aria-hidden className="w-4 border-t-[3px] border-current border-dashed" />
              {secondary}
            </span>
          )}
          {current.records != null && <span className="text-muted-foreground">{secondary}</span>}
        </span>
      </figcaption>
      {end > 0 && (
        <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-3 pr-2 text-xs text-muted-foreground">
          <div aria-hidden className="flex h-44 flex-col justify-between text-right leading-none">
            {[4, 3, 2, 1, 0].map(i => <span key={i}>{i * step}{weekly && '%'}</span>)}
          </div>
          <div className="relative my-1.5 rounded-sm has-focus-visible:outline-2 has-focus-visible:outline-offset-8 has-focus-visible:outline-brand">
            <svg aria-hidden className="absolute inset-0 size-full overflow-visible" preserveAspectRatio="none" viewBox="0 0 100 100">
              {[0, 25, 50, 75, 100].map(top => (
                <line key={top} y1={top} y2={top} x2="100" vectorEffect="non-scaling-stroke" className="stroke-border" />
              ))}
              <line x1={x(active)} x2={x(active)} y2="100" vectorEffect="non-scaling-stroke" className="stroke-brand/40" />
              <path d={path('value')} fill="none" strokeWidth="2.5" vectorEffect="non-scaling-stroke" className="stroke-brand" />
              {!weekly && <path d={path('errors')} fill="none" strokeWidth="2.5" strokeDasharray="5 4" vectorEffect="non-scaling-stroke" className="stroke-destructive" />}
            </svg>
            <svg aria-hidden className="absolute inset-0 size-full overflow-visible">
              {points.map((p, i) => p.value != null && (
                <circle key={p.date} cx={x(i) + '%'} cy={y(p.value) + '%'} r={i === active ? 5 : 3.5} strokeWidth="2" className="fill-white stroke-brand" />
              ))}
              {current.errors != null && (
                <circle cx={x(active) + '%'} cy={y(current.errors) + '%'} r="4" className="fill-destructive stroke-white" />
              )}
            </svg>
            <div aria-hidden className="absolute inset-x-0 top-full mt-3 flex justify-between">
              <span>{shortDate.format(Date.parse(points[0].date))}</span>
              {end > 1 && (
                <span className="absolute hidden -translate-x-1/2 @xs:block" style={{ left: x(middle) + '%' }}>
                  {shortDate.format(Date.parse(points[middle].date))}
                </span>
              )}
              <span>{shortDate.format(Date.parse(points[end].date))}</span>
            </div>
            <input
              type="range"
              aria-label={weekly ? 'Weekly attendance' : 'Daily events and errors'}
              aria-valuetext={[dateLabel, primary, secondary].filter(Boolean).join(', ')}
              className="absolute inset-0 size-full cursor-crosshair opacity-0"
              min={0}
              max={end}
              value={active}
              onChange={event => setSelected(event.currentTarget.valueAsNumber)}
              onPointerMove={event => {
                if (event.pointerType !== 'mouse' || event.buttons) return
                const { left, width } = event.currentTarget.getBoundingClientRect()
                setSelected(Math.round((event.clientX - left) * end / width))
              }}
            />
          </div>
        </div>
      )}
      {end > 0 && (
        <details className="mt-10 border-t border-border pt-1">
          <summary className="text-link w-fit cursor-pointer py-3">Data table</summary>
          <table className="data-table tabular-nums [&_td]:px-2 [&_th]:px-2">
            <caption className="sr-only">{weekly ? 'Weekly attendance' : 'Daily activity'}</caption>
            <thead>
              <tr>
                <th scope="col">{weekly ? 'Week of' : 'Date'}</th>
                <th scope="col" className="text-right">{weekly ? 'Rate' : 'Events'}</th>
                <th scope="col" className="text-right">{weekly ? 'Records' : 'Errors'}</th>
              </tr>
            </thead>
            <tbody>
              {points.map(p => (
                <tr key={p.date}>
                  <th scope="row" className="font-medium">{fullDate.format(Date.parse(p.date))}</th>
                  <td className="text-right">{p.value == null ? '—' : p.value + (weekly ? '%' : '')}</td>
                  <td className="text-right">{p.records ?? p.errors ?? 0}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </figure>
  )
}
