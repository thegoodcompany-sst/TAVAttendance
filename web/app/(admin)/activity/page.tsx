import { PageHeader } from '@/components/dashboard/page-header'
import { getAuditActors, getAuditLog, getRecentEvents } from '@/lib/queries/activity'
import { ActivityClient } from './activity-client'

export const metadata = { title: 'Activity' }
export const dynamic = 'force-dynamic'

export default async function ActivityPage({
  searchParams,
}: {
  searchParams: Promise<{
    user?: string
    table?: string
    before?: string
    platform?: string
    type?: string
  }>
}) {
  const filters = await searchParams
  const [audit, actors, events] = await Promise.all([
    getAuditLog({ user: filters.user, table: filters.table, before: filters.before }),
    getAuditActors(),
    getRecentEvents({ platform: filters.platform, type: filters.type }),
  ])

  return (
    <div className="page-stack">
      <PageHeader title="Activity" subtitle="Staff changes and app events in Singapore time." />
      <ActivityClient audit={audit} actors={actors} events={events} />
    </div>
  )
}
