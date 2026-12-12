import { Link } from '@/components/link'
import { redirect } from 'next/navigation'
import { getVerifiedViewer } from '@/lib/queries/viewer'
import { SignOutButton } from '@/components/sign-out-button'
import { Sidebar } from '@/components/dashboard/sidebar'
import { AnalyticsCapture } from '@/lib/analytics'
import { isDemoRequest } from '@/lib/demo/state'

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const [viewer, demo] = await Promise.all([getVerifiedViewer(), isDemoRequest()])
  if (!viewer) redirect('/login')
  const { user, profile } = viewer
  if (profile?.role === 'parent') redirect('/parent')
  if (profile?.role === 'tutor') redirect('/mobile/classes')

  if (profile?.role !== 'admin') {
    return (
      <main className="grid min-h-dvh place-items-center p-5">
        <section className="panel panel-body max-w-sm space-y-3 text-center">
          <h1 className="section-title">Admin access required</h1>
          <p className="text-sm text-muted-foreground">
            {profile?.role === 'arrival_station'
              ? 'This account is for the arrival station. Sign out and use your own account.'
              : 'Sign in with an admin account to use this dashboard.'}
          </p>
          <SignOutButton />
        </section>
      </main>
    )
  }

  const health = profile.enabled_flags.includes('analytics')
  return (
    <div className="flex min-h-dvh flex-col lg:flex-row print:block">
      {health && !demo && <AnalyticsCapture enabled userId={user.id} />}
      <a href="#main" className="skip-link">Skip to content</a>
      <Sidebar
        userName={profile.full_name || 'Admin'}
        isSuperadmin={profile.superadmin}
        showAwards={profile.enabled_flags.includes('awards')}
        showHealth={health}
        demo={demo}
      />
      <div className="flex min-w-0 flex-1 flex-col px-4 sm:px-6 lg:px-8 print:px-0">
        <main id="main" key={user.id} tabIndex={-1} className="min-w-0 flex-1 py-6 outline-none sm:py-8 print:py-0">
          {children}
        </main>
        <footer className="mx-auto flex w-full max-w-7xl flex-wrap items-center gap-x-5 border-t py-2 text-xs text-muted-foreground print:hidden">
          <span className="mr-auto">TAVA Attendance</span>
          <Link href="/privacy" className="inline-flex min-h-10 items-center rounded-md hover:underline">Data Protection Notice</Link>
          <Link href="/corrections" className="inline-flex min-h-10 items-center rounded-md hover:underline">Correction requests</Link>
        </footer>
      </div>
    </div>
  )
}
