import { PageHeader } from '@/components/dashboard/page-header'
import { ResultSlip } from '@/components/result-slip'
import { getAdminResultSlips } from '@/lib/queries/result-slips'
import { AcknowledgeButton } from './acknowledge-button'

export const metadata = { title: 'Result slips' }
export const dynamic = 'force-dynamic'

export default async function AdminResultSlipsPage() {
  const rows = await getAdminResultSlips()
  const groups = [
    { title: 'Pending review', slips: rows.filter(row => !row.acknowledged_at) },
    { title: 'Acknowledged', slips: rows.filter(row => row.acknowledged_at) },
  ]

  return (
    <div className="page-stack max-w-5xl">
      <PageHeader title="Result slips" />
      {!rows.length && (
        <div className="panel empty-state">
          <p>No result slips yet. New uploads will appear here for review.</p>
        </div>
      )}
      {groups.map(({ title, slips }) => slips.length > 0 && (
        <section className="panel" key={title}>
          <div className="panel-head">
            <h2 className="section-title">{title}</h2>
            <span className="text-sm font-semibold text-muted-foreground tabular-nums">
              {slips.length} {slips.length === 1 ? 'slip' : 'slips'}
            </span>
          </div>
          <ul className="divide-y divide-border">
            {slips.map(slip => {
              const studentName = slip.student?.full_name || 'Unknown student'
              return (
                <ResultSlip key={slip.id} slip={slip} studentName={studentName}>
                  <AcknowledgeButton id={slip.id} label={`${studentName} · ${slip.exam_name || 'Result slip'}`} />
                </ResultSlip>
              )
            })}
          </ul>
        </section>
      ))}
    </div>
  )
}
