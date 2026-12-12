import { Link } from '@/components/link'
import { notFound, redirect } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'
import { isFeatureEnabled } from '@/lib/feature-flags'
import { getParentResultSlips } from '@/lib/parent-queries'
import { PageHeader } from '@/components/dashboard/page-header'
import { ResultSlip } from '@/components/result-slip'
import { UploadForm } from './upload-form'

export const metadata = { title: 'Student result slips' }
export const dynamic = 'force-dynamic'

export default async function ParentResultsPage({
  params,
}: {
  params: Promise<{ studentId: string }>
}) {
  if (!(await isFeatureEnabled('parent_portal'))) redirect('/parent')

  const { studentId } = await params
  const result = await getParentResultSlips(studentId)
  if (!result) notFound()
  const { student, rows } = result

  return (
    <div className="page-stack">
      <div className="space-y-2">
        <Link href="/parent" className="text-link inline-flex min-h-11 items-center gap-2 text-sm">
          <ArrowLeft size={16} aria-hidden /> My children
        </Link>
        <PageHeader title="Result slips" subtitle={student.fullName} />
      </div>
      <section className="panel panel-body space-y-4">
        <h2 className="section-title">Upload a slip</h2>
        <UploadForm key={studentId} studentId={studentId} />
      </section>
      <section className="panel">
        <div className="panel-head">
          <h2 className="section-title">Upload history</h2>
        </div>
        {rows.length === 0 ? (
          <p className="empty-state">No slips yet. Upload a result slip above for the centre to review.</p>
        ) : (
          <ul className="divide-y divide-border">
            {rows.map(slip => <ResultSlip key={slip.id} slip={slip} />)}
          </ul>
        )}
      </section>
    </div>
  )
}
