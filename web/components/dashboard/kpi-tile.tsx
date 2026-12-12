import { cn } from '@/lib/utils'

type Props = {
  label: string
  value: number | string
  delta?: number
  deltaLabel?: string
  status?: 'green' | 'amber' | 'red'
  lowerIsBetter?: boolean
  accent?: boolean
}

const states = {
  green: { color: 'bg-emerald-600', label: 'Good' },
  amber: { color: 'bg-amber-500', label: 'Watch' },
  red: { color: 'bg-rose-600', label: 'Needs attention' },
}

export function KpiTile({ label, value, delta, deltaLabel, status, lowerIsBetter = false, accent }: Props) {
  return (
    <div className={cn('panel panel-body tabular-nums', accent && 'border-brand/20 bg-brand-soft')}>
      <p className="flex items-center gap-2 text-sm font-semibold text-muted-foreground">
        {label}
        {status && (
          <span className={cn('size-2 shrink-0 rounded-full', states[status].color)}>
            <span className="sr-only"> ({states[status].label})</span>
          </span>
        )}
      </p>
      <p className={cn('mt-1 text-2xl font-bold tracking-tight sm:text-3xl', accent && 'text-brand')}>
        {value}
      </p>
      {delta !== undefined && (
        <p className={cn('mt-1 text-sm font-semibold', delta === 0 ? 'text-muted-foreground' :
          (delta > 0) !== lowerIsBetter ? 'text-emerald-800' : 'text-rose-800')}>
          {delta > 0 ? '+' : ''}{delta}{deltaLabel}
        </p>
      )}
    </div>
  )
}
