import { getPendingCorrections } from '@/lib/queries/pdpa'
import { CorrectionRow } from './correction-row'
import { PageHeader } from '@/components/dashboard/page-header'

export const metadata = { title: 'Correction requests' }
export const dynamic = 'force-dynamic'

export default async function CorrectionsPage() {
  const requests = await getPendingCorrections()

  return (
    <div className="page-stack max-w-4xl">
      <PageHeader
        title="Correction requests"
        subtitle="Review proposed changes to student records under section 22 of the PDPA."
      />
      {requests.length === 0 ? (
        <div className="panel empty-state">No correction requests are waiting for review.</div>
      ) : (
        <section className="space-y-3">
          <h2 className="section-title">{requests.length} pending</h2>
          {requests.map(({ id, studentName, currentValue, requestedValue, createdAt, fieldName }) => (
            <CorrectionRow
              key={id}
              request={{ id, studentName, currentValue, requestedValue, createdAt, fieldName }}
            />
          ))}
        </section>
      )}
    </div>
  )
}
