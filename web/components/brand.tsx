import Image from 'next/image'
import { cn } from '@/lib/utils'

export function Brand({ className }: { className?: string }) {
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-2.5', className)}>
      <Image
        src="/tava-logo.png"
        alt="TAVA"
        width={512}
        height={272}
        sizes="76px"
        loading="eager"
        className="h-auto w-[4.75rem]"
      />
      <span className="text-base font-bold tracking-tight text-brand-ink">Attendance</span>
    </span>
  )
}
