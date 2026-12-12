'use client'

import { cn } from '@/lib/utils'

type Props = {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  disabled?: boolean
  id?: string
  'aria-label'?: string
}

export function Switch({ checked, onCheckedChange, ...props }: Props) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onCheckedChange(!checked)}
      className="inline-flex size-11 shrink-0 items-center rounded-lg disabled:opacity-55"
      {...props}
    >
      <span className={cn('flex h-6 w-11 items-center rounded-full transition-colors', checked ? 'bg-brand' : 'bg-slate-500')}>
        <span className={cn('size-5 rounded-full bg-white shadow-xs transition-transform', checked ? 'translate-x-[22px]' : 'translate-x-0.5')} />
      </span>
    </button>
  )
}
