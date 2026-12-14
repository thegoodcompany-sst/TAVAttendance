import { notFound } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { isSuperadmin } from '@/lib/superadmin'
import { FlagsList, type FlagRow } from './flags-list'
import { PageHeader } from '@/components/dashboard/page-header'

export default async function FeatureFlagsPage() {
  const supabase = await createClient()
  const { error: authError } = await supabase.auth.getUser()
  if (authError) throw authError

  // Hide the route's existence from ordinary admins (the (admin) layout already
  // guarantees user is a signed-in admin).
  if (!(await isSuperadmin(supabase))) notFound()

  // bounded: One row per migration-defined feature flag.
  const { data, error: queryError } = await supabase
    .from('feature_flags')
    .select('key, enabled, description, updated_at')
    .order('key', { ascending: true })
  if (queryError) throw queryError

  const flags = (data ?? []) as FlagRow[]

  return (
    <div className="max-w-3xl mx-auto space-y-8">
      <PageHeader
        title="Feature flags"
        subtitle="Toggle in-progress features across iOS, Android, and web. Changes take effect on next load."
      />

      <div className="bg-white rounded-2xl border border-border shadow-sm overflow-hidden">
        <div className="px-6 py-4 border-b border-border flex items-center justify-between">
          <h2 className="text-sm font-semibold text-foreground">Flags</h2>
          <span className="text-xs text-muted-foreground bg-muted px-2 py-0.5 rounded-full">
            {flags.length}
          </span>
        </div>
        {flags.length === 0 ? (
          <div className="px-6 py-10 text-center text-sm text-muted-foreground">
            No feature flags defined.
          </div>
        ) : (
          <FlagsList flags={flags} />
        )}
      </div>
    </div>
  )
}
