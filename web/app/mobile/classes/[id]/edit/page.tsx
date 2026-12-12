import { notFound, redirect } from 'next/navigation'
import { getMobileClassInfo, getMobileProfile } from '@/lib/mobile-queries'
import { PageHeader } from '@/components/dashboard/page-header'
import { MobileBackLink } from '@/components/mobile/back-link'
import { MobileClassForm } from '@/components/mobile/class-form'

export const metadata = { title: 'Edit class' }

export default async function EditMobileClassPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const [profile, classInfo] = await Promise.all([getMobileProfile(), getMobileClassInfo(id)])
  if (profile?.role !== 'admin') redirect(`/mobile/classes/${id}`)
  if (!classInfo) notFound()

  return (
    <>
      <MobileBackLink href={`/mobile/classes/${id}`}>{classInfo.name}</MobileBackLink>
      <div className="page-stack">
        <PageHeader title="Edit class" />
        <MobileClassForm initial={classInfo} />
      </div>
    </>
  )
}
