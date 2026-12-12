import { redirect } from 'next/navigation'
import { getMobileProfile } from '@/lib/mobile-queries'
import { NewStudentForm } from '@/app/(admin)/students/new/form'
import { PageHeader } from '@/components/dashboard/page-header'
import { MobileBackLink } from '@/components/mobile/back-link'

export const metadata = { title: 'Add student' }

export default async function NewMobileStudentPage() {
  const profile = await getMobileProfile()
  if (profile?.role !== 'admin') redirect('/mobile/students')

  return (
    <>
      <MobileBackLink href="/mobile/students">Students</MobileBackLink>
      <div className="page-stack">
        <PageHeader title="Add student" subtitle="Confirm parent or guardian consent before saving." />
        <div className="panel panel-body">
          <NewStudentForm returnPath="/mobile/students" />
        </div>
      </div>
    </>
  )
}
