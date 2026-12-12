import { Link } from '@/components/link'
import { Plus } from 'lucide-react'
import { getMobileProfile } from '@/lib/mobile-queries'
import { getStudentsWithResults } from '@/lib/queries/students'
import { directoryEntries } from '@/lib/student-directory'
import { PageHeader } from '@/components/dashboard/page-header'
import { MobileStudentList } from '@/components/mobile/student-list'

export const metadata = { title: 'Students' }
export const dynamic = 'force-dynamic'

export default async function MobileStudentsPage() {
  const [profile, { students, results }] = await Promise.all([getMobileProfile(), getStudentsWithResults()])

  return (
    <div className="page-stack">
      <PageHeader title="Students" subtitle={`${students.length} active student${students.length === 1 ? '' : 's'}`}>
        {profile?.role === 'admin' && (
          <Link href="/mobile/students/new" className="btn btn-primary">
            <Plus size={18} aria-hidden="true" /> Add student
          </Link>
        )}
      </PageHeader>
      <MobileStudentList students={directoryEntries(students, results)} />
    </div>
  )
}
