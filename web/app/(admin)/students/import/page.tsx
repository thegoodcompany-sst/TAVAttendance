import { PageHeader } from '@/components/dashboard/page-header'
import { BULK_IMPORT_MAX_ROWS, STUDENT_CSV_HEADER } from '@/lib/csv'
import { StudentsBackLink } from '../back-link'
import { ImportForm } from './form'

export const metadata = { title: 'Import students' }
export const dynamic = 'force-dynamic'

export default function ImportStudentsPage() {
  return (
    <div className="page-stack max-w-3xl">
      <StudentsBackLink />
      <PageHeader
        title="Import students"
        subtitle={`Paste up to ${BULK_IMPORT_MAX_ROWS} students at a time. Only the full name is required.`}
      />
      <div className="panel">
        <div className="panel-body border-b text-sm">
          <h2 className="font-semibold text-brand-ink">CSV column order</h2>
          <code className="mt-2 block rounded-lg bg-muted px-3 py-2 wrap-anywhere">
            {STUDENT_CSV_HEADER.replaceAll(',', ', ')}
          </code>
          <p className="mt-2 text-muted-foreground">
            Use YYYY-MM-DD for dates. Leave missing fields blank and keep the commas in place.
          </p>
        </div>
        <ImportForm />
      </div>
    </div>
  )
}
