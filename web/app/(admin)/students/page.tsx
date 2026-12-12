import { Link } from '@/components/link'
import { FileUp, QrCode, UserPlus } from 'lucide-react'
import { PageHeader } from '@/components/dashboard/page-header'
import { isFeatureEnabled } from '@/lib/feature-flags'
import { getStudentsWithResults } from '@/lib/queries/students'
import { StudentDirectory } from './directory'
import { directoryEntries } from '@/lib/student-directory'

export const metadata = { title: 'Students' }
export const dynamic = 'force-dynamic'

export default async function StudentsPage() {
  const [{ students, results }, showQr] = await Promise.all([
    getStudentsWithResults(),
    isFeatureEnabled('qr_sign_in'),
  ])

  return (
    <div className="page-stack">
      <PageHeader
        title="Students"
        subtitle={`${students.length} active student${students.length === 1 ? '' : 's'}`}
      >
        <Link href="/students/new" className="btn btn-primary">
          <UserPlus size={17} aria-hidden /> Add student
        </Link>
        <Link href="/students/import" className="btn btn-secondary">
          <FileUp size={17} aria-hidden /> Import CSV
        </Link>
        {showQr && (
          <Link href="/students/qr" className="btn btn-secondary">
            <QrCode size={17} aria-hidden /> QR codes
          </Link>
        )}
      </PageHeader>

      {students.length ? (
        <StudentDirectory students={directoryEntries(students, results)} />
      ) : (
        <div className="panel empty-state">
          <h2 className="section-title">No active students</h2>
          <p className="mt-1">Add one student or import a CSV to start the register.</p>
        </div>
      )}
    </div>
  )
}
