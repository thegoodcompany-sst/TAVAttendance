import { cn, initials } from '@/lib/utils'

const colors = [
  'bg-blue-100 text-blue-800',
  'bg-violet-100 text-violet-800',
  'bg-emerald-100 text-emerald-800',
  'bg-amber-100 text-amber-900',
  'bg-rose-100 text-rose-800',
]

const sizes = { sm: 'size-8 text-xs', md: 'size-10 text-sm', lg: 'size-12 text-base' }

export function Avatar({ name, size = 'md', className }: {
  name: string
  size?: keyof typeof sizes
  className?: string
}) {
  const color = (name.charCodeAt(0) + name.length) % colors.length
  return (
    <span
      aria-hidden="true"
      className={cn('inline-flex shrink-0 items-center justify-center rounded-full font-bold', colors[color] ?? colors[0], sizes[size], className)}
    >
      {initials(name)}
    </span>
  )
}
