import { notFound } from 'next/navigation'
import { createClient, getVerifiedUser } from '@/lib/supabase/server'
import { isSuperadmin } from '@/lib/superadmin'
import { getFeatureFlagSettings } from '@/lib/queries/users'
import { FlagsList } from './flags-list'
import { PageHeader } from '@/components/dashboard/page-header'

export const metadata = { title: 'Feature flags' }

export default async function FeatureFlagsPage() {
  const supabase = await createClient()
  const { error: authError } = await getVerifiedUser(supabase)
  if (authError) throw authError
  if (!(await isSuperadmin(supabase))) notFound()

  const flags = await getFeatureFlagSettings()

  return (
    <div className="page-stack max-w-4xl">
      <PageHeader
        title="Feature flags"
        subtitle="Changes apply across iOS, Android and web the next time each app loads."
      />
      <section className="panel">
        <header className="panel-head">
          <h2 className="section-title">Centre-wide features</h2>
          <p className="text-sm tabular-nums text-muted-foreground">
            {flags.filter(flag => flag.enabled).length} of {flags.length} on
          </p>
        </header>
        {flags.length === 0 ? (
          <p className="empty-state">No features are available to switch on.</p>
        ) : (
          <FlagsList flags={flags} />
        )}
      </section>
    </div>
  )
}
