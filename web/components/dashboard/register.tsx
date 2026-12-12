import { Link } from '@/components/link'
import { ArrowRight } from 'lucide-react'
import { cn } from '@/lib/utils'

export const categories = [
  { key: 'present', label: 'On time', field: 'presentCount', color: 'bg-emerald-600' },
  { key: 'late', label: 'Late', field: 'lateCount', color: 'bg-accent-marigold' },
  { key: 'absent', label: 'Absent', field: 'absentCount', color: 'bg-rose-500' },
  { key: 'unmarked', label: 'Not here yet', field: 'notHereCount', color: 'bg-slate-300' },
] as const

type Counts = Record<(typeof categories)[number]['field'], number>

export function RegisterStrip({ counts, size, compact = false }: {
  counts: Counts
  size: number
  compact?: boolean
}) {
  const divided = size > 1 && size <= (compact ? 18 : 48)
  const segment = divided ? `${100 / size}%` : undefined
  return (
    <div
      aria-hidden="true"
      className={cn('flex w-full overflow-hidden rounded bg-slate-100', compact ? 'h-1.5' : 'h-4')}
      style={divided ? { maskImage: `repeating-linear-gradient(90deg, #000 0, #000 calc(${segment} - 2px), transparent calc(${segment} - 2px), transparent ${segment})` } : undefined}
    >
      {categories.map(item => counts[item.field] > 0 && (
        <div key={item.key} className={item.color} style={{ flex: counts[item.field] }} />
      ))}
    </div>
  )
}

export function RegisterSummary({ counts }: { counts: Counts & { totalExpected: number } }) {
  const { totalExpected, presentCount, lateCount } = counts
  const arrived = presentCount + lateCount
  return (
    <section className="panel overflow-hidden" aria-labelledby="arrivals">
      <div className="space-y-4 p-4 min-[24rem]:p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="arrivals" className="section-title">Student arrivals</h2>
          <Link href="/overview" className="text-link inline-flex min-h-10 items-center gap-1.5 rounded-md text-sm">
            Overview <ArrowRight size={16} aria-hidden="true" />
          </Link>
        </div>
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 tabular-nums">
          <p className="flex flex-wrap items-baseline gap-x-2 text-base font-medium text-muted-foreground">
            <strong className="text-[2.75rem] leading-none font-bold tracking-[-0.055em] text-brand-ink">{arrived}</strong>
            of {totalExpected} checked in
          </p>
          {totalExpected > 0 && <p className="text-sm font-medium text-muted-foreground">
            <strong className="font-bold text-brand-ink">{Math.round(arrived * 100 / totalExpected)}%</strong><span className="sr-only"> checked in</span>
          </p>}
        </div>
        <RegisterStrip counts={counts} size={totalExpected} />
      </div>
      <div className="grid grid-cols-2 border-t bg-slate-50/65 sm:grid-cols-4">
        {categories.map(({ key, field, color, label }) => (
          <Link
            key={key}
            href={`/overview?status=${key}`}
            className="group flex items-center justify-between gap-x-1 border-l px-2.5 py-3 transition-colors odd:border-l-0 hover:bg-brand-soft focus-visible:-outline-offset-3 min-[24rem]:gap-x-2 min-[24rem]:px-4 max-sm:nth-[n+3]:border-t sm:px-5 sm:py-4 sm:odd:not-first:border-l lg:px-6"
          >
            <span className="inline-flex min-w-0 items-center gap-1.5 text-[0.8125rem] font-medium text-muted-foreground group-hover:text-brand min-[24rem]:gap-2 min-[24rem]:text-sm">
              <span className={`size-2.5 shrink-0 rounded-[3px] ${color}`} aria-hidden="true" />
              {label}
            </span>
            <strong className="text-[1.375rem] leading-tight font-bold tracking-tight tabular-nums">{counts[field]}</strong>
          </Link>
        ))}
      </div>
    </section>
  )
}
