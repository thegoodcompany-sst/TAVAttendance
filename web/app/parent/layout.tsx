import { Link } from '@/components/link'
import { redirect } from 'next/navigation'
import { Brand } from '@/components/brand'
import { SignOutButton } from '@/components/sign-out-button'
import { getVerifiedViewer } from '@/lib/queries/viewer'

export default async function ParentLayout({ children }: { children: React.ReactNode }) {
  const viewer = await getVerifiedViewer()
  if (!viewer) redirect('/login')
  const role = viewer.profile?.role
  if (role === 'tutor') redirect('/mobile/classes')
  if (role === 'admin') redirect('/')

  return (
    <div className="min-h-dvh bg-surface">
      <header className="border-b border-border bg-white">
        <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-6">
          <Link href="/parent" className="flex min-h-11 flex-col items-start justify-center gap-x-3 rounded-lg sm:flex-row sm:items-center">
            <Brand />
            <span className="text-sm font-semibold text-muted-foreground sm:border-l sm:border-border sm:pl-3">
              Parent portal
            </span>
          </Link>
          <SignOutButton />
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-5 sm:px-6 sm:py-8">
        {role === 'parent' ? children : (
          <div className="panel panel-body space-y-3">
            <h1 className="section-title">Parent account required</h1>
            <p className="text-sm text-muted-foreground">
              Sign out and use the parent account linked to your child.
            </p>
          </div>
        )}
      </main>
    </div>
  )
}
