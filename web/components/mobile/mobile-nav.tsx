'use client'

import { Link } from '@/components/link'
import { usePathname } from 'next/navigation'
import { BookOpen, ClipboardCheck, Users } from 'lucide-react'
import { cn } from '@/lib/utils'

const baseItems = [
  { href: '/mobile/classes', label: 'Classes', Icon: BookOpen },
  { href: '/mobile/students', label: 'Students', Icon: Users },
]

export function MobileNav({ isAdmin }: { isAdmin: boolean }) {
  const pathname = usePathname()
  const items = isAdmin
    ? [...baseItems, { href: '/mobile/sign-in', label: 'Sign in', Icon: ClipboardCheck }]
    : baseItems

  return (
    <nav aria-label="Mobile staff navigation" className="fixed inset-x-0 bottom-0 z-40 bg-white pb-[env(safe-area-inset-bottom)]">
      <div className="border-t">
        <div className="mx-auto flex h-[calc(4.5rem-1px)] max-w-3xl items-center gap-2 px-4 sm:px-6">
          {items.map(({ href, label, Icon }) => {
            const active = pathname === href || pathname.startsWith(`${href}/`) ||
              (href === '/mobile/classes' && pathname.startsWith('/mobile/sessions/'))
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? 'location' : undefined}
                className={cn(
                  'flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-xl text-xs font-bold transition-colors sm:flex-row sm:gap-2 sm:text-sm',
                  active ? 'bg-brand-soft text-brand' : 'text-muted-foreground hover:bg-surface hover:text-brand-ink'
                )}
              >
                <Icon size={20} strokeWidth={active ? 2.4 : 2} aria-hidden="true" />
                {label}
              </Link>
            )
          })}
        </div>
      </div>
    </nav>
  )
}
