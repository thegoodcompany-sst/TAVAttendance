import { Link } from '@/components/link'
import { redirect } from 'next/navigation'
import { ArrowUpRight } from 'lucide-react'
import { getMobileProfile } from '@/lib/mobile-queries'
import { SignOutButton } from '@/components/sign-out-button'
import { MobileNav } from '@/components/mobile/mobile-nav'
import { isDemoRequest } from '@/lib/demo/state'
import { DemoBadge } from '@/components/demo/demo-badge'

export default async function MobileLayout({ children }: { children: React.ReactNode }) {
  const [profile, demo] = await Promise.all([getMobileProfile(), isDemoRequest()])
  if (!profile) redirect('/login?next=/mobile/classes')
  if (profile.role === 'parent') redirect('/parent')
  if (profile.role !== 'admin' && profile.role !== 'tutor') redirect('/login')
  const isAdmin = profile.role === 'admin'

  return (
    <div className="min-h-dvh bg-surface pb-[calc(4.5rem+env(safe-area-inset-bottom))]">
      <header className="border-b bg-white">
        <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-x-3 px-4 py-2 sm:px-6">
          <Link href="/mobile/classes" className="min-w-0 flex-1 basis-32 rounded-lg py-1">
            <span className="font-display text-lg font-bold tracking-tight">
              <span className="text-brand">TAVA</span> Roll call
            </span>
            <span className="flex gap-1.5 text-xs text-muted-foreground">
              <span className="truncate">{profile.fullName}</span>
              <span className="shrink-0">· {isAdmin ? 'Admin' : 'Tutor'}</span>
            </span>
          </Link>
          {demo && <div className="order-last w-full sm:order-none sm:w-auto"><DemoBadge /></div>}
          <div className="ml-auto flex items-center gap-1">
            {isAdmin && (
              <Link
                href="/"
                aria-label="Open desktop dashboard"
                title="Open desktop dashboard"
                className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-lg text-sm font-semibold text-brand hover:bg-brand-soft sm:px-2"
              >
                <span className="hidden sm:inline">Dashboard</span>
                <ArrowUpRight size={18} aria-hidden="true" />
              </Link>
            )}
            <SignOutButton />
          </div>
        </div>
      </header>
      <main
        key={profile.userId}
        className="mx-auto max-w-3xl px-4 py-5 wrap-anywhere sm:px-6 sm:py-7 [&_:focus]:scroll-mb-[calc(5rem+env(safe-area-inset-bottom))]"
      >
        {children}
      </main>
      <MobileNav isAdmin={isAdmin} />
    </div>
  )
}
