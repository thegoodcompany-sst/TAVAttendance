import { notFound, redirect } from 'next/navigation'
import { getMobileClassInfo, getMobileEnrollmentData, getMobileProfile } from '@/lib/mobile-queries'
import { PageHeader } from '@/components/dashboard/page-header'
import { MobileBackLink } from '@/components/mobile/back-link'
import { EnrollmentList } from '@/components/mobile/enrollment-list'

export const metadata = { title: 'Manage students' }

export default async function MobileEnrollmentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const [profile, classInfo, enrollment] = await Promise.all([
    getMobileProfile(),
    getMobileClassInfo(id),
    getMobileEnrollmentData(id),
  ])
  if (profile?.role !== 'admin') redirect(`/mobile/classes/${id}`)
  if (!classInfo) notFound()

  return (
    <>
      <MobileBackLink href={`/mobile/classes/${id}`}>{classInfo.name}</MobileBackLink>
      <div className="page-stack">
        <PageHeader title="Manage students" subtitle="Select students to enrol them. Changes save immediately." />
        <EnrollmentList classId={id} students={enrollment.students} initialEnrolledIds={enrollment.enrolledIds} />
      </div>
    </>
  )
}
