import { PageHeader } from '@/components/dashboard/page-header'
import { StudentsBackLink } from '../back-link'
import { NewStudentForm } from './form'

export const metadata = { title: 'Add student' }
export const dynamic = 'force-dynamic'

export default function NewStudentPage() {
  return (
    <div className="page-stack max-w-2xl">
      <StudentsBackLink />
      <PageHeader
        title="Add student"
        subtitle="Enter the student’s full name and confirm consent. All other fields are optional."
      />
      <div className="panel panel-body">
        <NewStudentForm />
      </div>
    </div>
  )
}
