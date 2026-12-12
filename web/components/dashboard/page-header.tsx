import { cn } from '@/lib/utils'

export function PageHeader({ title, subtitle, children, className }: {
  title: string
  subtitle?: string
  children?: React.ReactNode
  className?: string
}) {
  return (
    <header className={cn('flex flex-wrap items-center justify-between gap-x-5 gap-y-3', className)}>
      <div className="min-w-0">
        <h1 className="font-display text-[1.7rem] leading-tight font-bold tracking-[-0.035em] text-brand-ink sm:text-[2rem]">
          {title}
        </h1>
        {subtitle && <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{subtitle}</p>}
      </div>
      {children && <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">{children}</div>}
    </header>
  )
}
